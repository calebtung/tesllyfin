import QRCode from "qrcode";
import { icons } from "./icons";
import { clear, el } from "./ui/dom";
import { validateServerUrl, formatTime, ticksToSeconds, secondsToTicks } from "./url";
import { resolveDisplayDuration, skipBy, sliderToSeconds, secondsToSlider, SKIP_SECONDS, createSeekDebouncer } from "./player/seek";
import { isAbortError, PlaybackSession } from "./player/session";
import { PageExitTeardown } from "./player/exit";
import {
  clearSession,
  getDeviceId,
  loadQuality,
  loadSession,
  peekServerUrl,
  saveQuality,
  saveSession,
  type Session,
} from "./storage";
import { JellyfinClient, JellyfinError } from "./jellyfin/client";
import type { BaseItem, MediaSegment, MediaStream } from "./jellyfin/types";
import { isImageSubtitle, QUALITY_TIERS, type QualityId } from "./jellyfin/profile";
import { playTestChime, runCapabilityChecks } from "./diagnostics/checks";
import { PlayerEngine, type PlayerStatus } from "./player/engine";
import { cueAtTime, parseVtt, type VttCue } from "./player/vtt";
import {
  demoEpisodes,
  demoItem,
  demoLatest,
  demoLibraries,
  demoMovies,
  demoNextUp,
  demoPoster,
  demoResume,
  demoSeasons,
  demoShows,
  demoSegments,
} from "./demo/data";

type Route =
  | { name: "login" }
  | { name: "diagnostics"; demo?: boolean }
  | { name: "home"; demo?: boolean }
  | { name: "libraries"; demo?: boolean }
  | { name: "library"; id: string; demo?: boolean }
  | { name: "item"; id: string; demo?: boolean }
  | { name: "search"; demo?: boolean }
  | { name: "play"; id: string; demo?: boolean }
  | { name: "settings" };

let root: HTMLElement;
let session: Session | null = null;
let client: JellyfinClient | null = null;
let quickPoll: number | null = null;
let playerCleanup: (() => Promise<void>) | null = null;
let renderGeneration = 0;

async function runPlayerCleanup(): Promise<void> {
  const cleanup = playerCleanup;
  playerCleanup = null;
  if (cleanup) await cleanup();
}

export function startApp(appRoot: HTMLElement): void {
  root = appRoot;
  session = loadSession();
  if (session) {
    client = new JellyfinClient(session);
  }
  window.addEventListener("hashchange", () => {
    void render();
  });
  if (!location.hash) location.hash = session ? "#/home" : "#/login";
  void render();
}

function parseRoute(): Route {
  const hash = location.hash.replace(/^#/, "") || "/login";
  const parts = hash.split("/").filter(Boolean);
  const demo = parts[0] === "demo";
  const offset = demo ? 1 : 0;
  const head = parts[offset] ?? (demo ? "home" : "login");
  const id = parts[offset + 1];
  if (head === "login") return { name: "login" };
  if (head === "diagnostics") return { name: "diagnostics", demo };
  if (head === "libraries") return { name: "libraries", demo };
  if (head === "library" && id) return { name: "library", id, demo };
  if (head === "item" && id) return { name: "item", id, demo };
  if (head === "search") return { name: "search", demo };
  if (head === "play" && id) return { name: "play", id, demo };
  if (head === "settings") return { name: "settings" };
  return { name: "home", demo };
}

function go(path: string): void {
  location.hash = path;
}

async function render(): Promise<void> {
  const generation = ++renderGeneration;
  await runPlayerCleanup();
  if (generation !== renderGeneration) return;
  if (quickPoll) {
    window.clearInterval(quickPoll);
    quickPoll = null;
  }
  const route = parseRoute();
  const demo = "demo" in route ? Boolean(route.demo) : false;
  if (!demo && !session && route.name !== "login" && route.name !== "diagnostics") {
    go("#/login");
    return;
  }
  clear(root);
  window.scrollTo(0, 0);
  if (route.name === "login") {
    root.append(renderLogin());
    return;
  }
  if (route.name === "play") {
    const player = await renderPlayer(route.id, demo);
    if (generation !== renderGeneration) {
      await runPlayerCleanup();
      return;
    }
    root.append(player);
    return;
  }
  const shell = el("div", { class: "shell" }, [renderHeader(demo), el("main", { class: "page", id: "page" })]);
  root.append(shell);
  const page = shell.querySelector("#page") as HTMLElement;
  try {
    if (route.name === "diagnostics") page.append(await renderDiagnostics(demo));
    else if (route.name === "home") page.append(await renderHome(demo));
    else if (route.name === "libraries") page.append(await renderLibraries(demo));
    else if (route.name === "library") page.append(await renderLibrary(route.id, demo));
    else if (route.name === "item") page.append(await renderItem(route.id, demo));
    else if (route.name === "search") page.append(renderSearch(demo));
    else if (route.name === "settings") page.append(renderSettings());
  } catch (error) {
    page.append(el("p", { class: "error" }, [error instanceof Error ? error.message : "Something went wrong"]));
  }
}

function renderHeader(demo: boolean): HTMLElement {
  const prefix = demo ? "#/demo" : "#";
  return el("header", { class: "topbar" }, [
    el("div", { class: "brand" }, [demo ? "Tesllyfin Demo" : "Tesllyfin"]),
    iconLink(`${prefix}/home`, icons.home, "Home"),
    iconLink(`${prefix}/search`, icons.search, "Search"),
    iconLink(`${prefix}/diagnostics`, icons.diag, "Diagnostics"),
    iconLink("#/settings", icons.settings, "Settings"),
  ]);
}

function iconLink(href: string, icon: string, label: string): HTMLElement {
  const button = el("button", { class: "icon-btn", title: label, "aria-label": label, html: icon });
  button.addEventListener("click", () => go(href));
  return button;
}

function renderLogin(): HTMLElement {
  const wrap = el("div", { class: "login-wrap stack" });
  wrap.append(el("h1", {}, ["Tesllyfin"]));
  wrap.append(el("p", { class: "muted" }, ["Passenger playback for a self-hosted Jellyfin server in the Tesla browser."]));

  const urlInput = el("input", {
    id: "server-url",
    type: "url",
    placeholder: "https://jellyfin.example.com",
    value: peekServerUrl(),
    autocomplete: "url",
  }) as HTMLInputElement;
  const errorBox = el("p", { class: "error", id: "login-error" });
  wrap.append(el("label", { class: "stack" }, ["Jellyfin HTTPS URL", urlInput]));

  const tabs = el("div", { class: "tabs" });
  const qcTab = el("button", { class: "active", id: "tab-qc" }, ["Quick Connect"]);
  const pwTab = el("button", { id: "tab-pw" }, ["Username"]);
  tabs.append(qcTab, pwTab);
  wrap.append(tabs);

  const qcPanel = el("div", { class: "card stack", id: "qc-panel" });
  const qcBtn = el("button", { class: "primary", id: "qc-start" }, ["Show Quick Connect code"]);
  const qcStatus = el("div", { class: "stack", id: "qc-status" });
  qcPanel.append(el("p", { class: "muted" }, ["Approve the 6-character code from the Jellyfin app on your phone."]), qcBtn, qcStatus);

  const pwPanel = el("div", { class: "card stack hidden", id: "pw-panel" });
  pwPanel.style.display = "none";
  const userInput = el("input", { id: "username", placeholder: "Username", autocomplete: "username" }) as HTMLInputElement;
  const passInput = el("input", { id: "password", type: "password", placeholder: "Password", autocomplete: "current-password" }) as HTMLInputElement;
  const pwBtn = el("button", { class: "primary", id: "pw-start" }, ["Sign in"]);
  pwPanel.append(userInput, passInput, pwBtn);

  wrap.append(
    el("div", { class: "row" }, [
      actionButton("Diagnostics", () => go("#/diagnostics")),
      actionButton("Browse demo library", () => go("#/demo/home")),
    ]),
  );
  wrap.append(qcPanel, pwPanel, errorBox);

  const showTab = (qc: boolean) => {
    qcTab.classList.toggle("active", qc);
    pwTab.classList.toggle("active", !qc);
    qcPanel.style.display = qc ? "flex" : "none";
    pwPanel.style.display = qc ? "none" : "flex";
  };
  qcTab.addEventListener("click", () => showTab(true));
  pwTab.addEventListener("click", () => showTab(false));

  const requireUrl = () => {
    const result = validateServerUrl(urlInput.value);
    if (!result.ok) {
      errorBox.textContent = result.error;
      errorBox.scrollIntoView({ block: "nearest" });
      return null;
    }
    errorBox.textContent = "";
    return result.url;
  };

  qcBtn.addEventListener("click", async () => {
    const serverUrl = requireUrl();
    if (!serverUrl) return;
    qcBtn.setAttribute("disabled", "true");
    try {
      const temp = new JellyfinClient({ serverUrl, deviceId: getDeviceId() });
      const started = await temp.initiateQuickConnect();
      qcStatus.replaceChildren();
      const qrHost = el("div", { class: "qr", id: "qc-qr" });
      qcStatus.append(el("div", { class: "qc-code", id: "qc-code" }, [started.Code]));
      qcStatus.append(qrHost);
      qcStatus.append(el("p", { class: "muted" }, ["Waiting for approval..."]));
      const svg = await QRCode.toString(started.Code, { type: "svg", margin: 1, width: 180 });
      qrHost.innerHTML = svg;
      quickPoll = window.setInterval(async () => {
        try {
          const state = await temp.pollQuickConnect(started.Secret);
          if (!state.Authenticated) return;
          if (quickPoll) window.clearInterval(quickPoll);
          const auth = await temp.authenticateWithQuickConnect(started.Secret);
          finishLogin(serverUrl, auth.AccessToken, auth.User.Id);
        } catch (error) {
          errorBox.textContent = error instanceof Error ? error.message : "Quick Connect failed";
        }
      }, 2500);
    } catch (error) {
      errorBox.textContent = error instanceof JellyfinError ? error.message : "Could not start Quick Connect. Confirm the server URL and CORS.";
    } finally {
      qcBtn.removeAttribute("disabled");
    }
  });

  pwBtn.addEventListener("click", async () => {
    const serverUrl = requireUrl();
    if (!serverUrl) return;
    try {
      const temp = new JellyfinClient({ serverUrl, deviceId: getDeviceId() });
      const auth = await temp.authenticateByName(userInput.value, passInput.value);
      passInput.value = "";
      finishLogin(serverUrl, auth.AccessToken, auth.User.Id);
    } catch (error) {
      errorBox.textContent = error instanceof Error ? error.message : "Sign-in failed";
    }
  });

  return wrap;
}

function finishLogin(serverUrl: string, accessToken: string, userId: string): void {
  session = saveSession({ serverUrl, accessToken, userId });
  client = new JellyfinClient(session);
  go("#/home");
}

function actionButton(label: string, onClick: () => void, className = ""): HTMLButtonElement {
  const button = el("button", { class: className }, [label]) as HTMLButtonElement;
  button.addEventListener("click", onClick);
  return button;
}

async function renderDiagnostics(demo: boolean): Promise<HTMLElement> {
  const box = el("div", { class: "stack", id: "diagnostics" });
  box.append(el("h1", {}, ["In-car diagnostics"]));
  const urlInput = el("input", {
    id: "diag-url",
    placeholder: "https://jellyfin.example.com",
    value: peekServerUrl(),
  }) as HTMLInputElement;
  const list = el("div", { class: "card", id: "diag-results" });
  const run = async () => {
    list.replaceChildren(el("p", { class: "muted" }, ["Running checks..."]));
    const results = await runCapabilityChecks(urlInput.value || undefined);
    list.replaceChildren();
    for (const result of results) {
      list.append(
        el("div", { class: `check ${result.ok ? "ok" : "bad"}` }, [
          el("div", {}, [el("strong", {}, [result.label]), el("div", { class: "muted" }, [result.detail])]),
          el("strong", {}, [result.ok ? "PASS" : "CHECK"]),
        ]),
      );
    }
  };
  const chime = actionButton("Play test chime", () => {
    void playTestChime();
  }, "primary");
  chime.id = "test-chime";
  box.append(urlInput, el("div", { class: "row" }, [actionButton("Run checks", () => void run(), "primary"), chime]), list);
  if (demo) box.append(el("p", { class: "muted" }, ["Demo mode does not contact a Jellyfin server unless you enter a URL."]));
  await run();
  return box;
}

async function renderHome(demo: boolean): Promise<HTMLElement> {
  const page = el("div", { id: "home-view" });
  page.append(el("h1", {}, ["Home"]));
  const resume = demo ? demoResume : (await client!.getResumeItems()).Items;
  const next = demo ? demoNextUp : (await client!.getNextUp()).Items;
  const latest = demo ? demoLatest : await client!.getLatest();
  page.append(rail("Continue Watching", resume, demo));
  page.append(rail("Next Up", next, demo));
  page.append(rail("Recently Added", latest, demo));
  page.append(actionButton("Libraries", () => go(demo ? "#/demo/libraries" : "#/libraries")));
  return page;
}

async function renderLibraries(demo: boolean): Promise<HTMLElement> {
  const views = demo ? demoLibraries : (await client!.getUserViews()).Items;
  const page = el("div", { class: "stack" });
  page.append(el("h1", {}, ["Libraries"]));
  const grid = el("div", { class: "grid" });
  for (const view of views) {
    grid.append(posterButton(view, demo, () => go(`${demo ? "#/demo" : "#"}/library/${view.Id}`)));
  }
  page.append(grid);
  return page;
}

async function renderLibrary(id: string, demo: boolean): Promise<HTMLElement> {
  const page = el("div", { class: "stack" });
  if (demo) {
    const lib = demoLibraries.find((item) => item.Id === id);
    page.append(el("h1", {}, [lib?.Name ?? "Library"]));
    const items = lib?.CollectionType === "tvshows" ? demoShows : demoMovies;
    page.append(posterGrid(items, demo));
    return page;
  }
  const view = await client!.getItem(id);
  page.append(el("h1", {}, [view.Name]));
  const type = view.CollectionType === "tvshows" ? "Series" : view.CollectionType === "movies" ? "Movie" : undefined;
  const items = await client!.getItems({ parentId: id, includeItemTypes: type, recursive: Boolean(type) });
  page.append(posterGrid(items.Items, demo));
  return page;
}

async function renderItem(id: string, demo: boolean): Promise<HTMLElement> {
  const item = demo ? demoItem(id) : await client!.getItem(id);
  if (!item) return el("p", { class: "error" }, ["Title not found"]);
  const page = el("div", { class: "detail", id: "item-view" });
  page.append(el("h1", {}, [item.Name]));
  if (item.SeriesName) page.append(el("p", { class: "muted" }, [`${item.SeriesName} · S${item.ParentIndexNumber ?? "?"}E${item.IndexNumber ?? "?"}`]));
  if (item.Overview) page.append(el("p", {}, [item.Overview]));
  if (item.Type === "Series") {
    const seasons = demo ? demoSeasons : (await client!.getSeasons(item.Id)).Items;
    for (const season of seasons) {
      page.append(el("h2", {}, [season.Name]));
      const episodes = demo ? demoEpisodes : (await client!.getEpisodes(item.Id, season.Id)).Items;
      page.append(posterGrid(episodes, demo));
    }
  } else if (item.Type === "Season") {
    const episodes = demo ? demoEpisodes : (await client!.getEpisodes(item.SeriesId ?? "", item.Id)).Items;
    page.append(posterGrid(episodes, demo));
  } else {
    const play = actionButton("Play", () => go(`${demo ? "#/demo" : "#"}/play/${item.Id}`), "primary");
    play.id = "play-button";
    page.append(play);
  }
  return page;
}

function renderSearch(demo: boolean): HTMLElement {
  const page = el("div", { class: "stack" });
  page.append(el("h1", {}, ["Search"]));
  const input = el("input", { id: "search-input", placeholder: "Movies, shows, episodes" }) as HTMLInputElement;
  const results = el("div", { id: "search-results" });
  const run = async () => {
    const term = input.value.trim();
    if (!term) {
      results.replaceChildren();
      return;
    }
    const items = demo
      ? [...demoMovies, ...demoShows, ...demoEpisodes].filter((item) => item.Name.toLowerCase().includes(term.toLowerCase()))
      : (await client!.getItems({ searchTerm: term, recursive: true, includeItemTypes: "Movie,Series,Episode", limit: 40 })).Items;
    results.replaceChildren(posterGrid(items, demo));
  };
  input.addEventListener("input", () => {
    void run();
  });
  page.append(input, results);
  return page;
}

function renderSettings(): HTMLElement {
  const page = el("div", { class: "stack" });
  page.append(el("h1", {}, ["Settings"]));
  const quality = el("select", { id: "quality-select" }) as HTMLSelectElement;
  for (const tier of QUALITY_TIERS) {
    const option = el("option", { value: tier.id }, [tier.label]) as HTMLOptionElement;
    if (tier.id === loadQuality()) option.selected = true;
    quality.append(option);
  }
  quality.addEventListener("change", () => saveQuality(quality.value));
  page.append(el("label", { class: "stack" }, ["Default quality", quality]));
  page.append(actionButton("Diagnostics", () => go("#/diagnostics")));
  if (session) {
    page.append(
      actionButton("Sign out", () => {
        clearSession();
        session = null;
        client = null;
        go("#/login");
      }),
    );
  }
  return page;
}

function rail(title: string, items: BaseItem[], demo: boolean): HTMLElement {
  const section = el("section", { class: "rail" });
  section.append(el("h2", {}, [title]));
  const scroller = el("div", { class: "scroller" });
  if (items.length === 0) scroller.append(el("p", { class: "muted" }, ["Nothing here yet."]));
  for (const item of items) scroller.append(posterButton(item, demo));
  section.append(scroller);
  return section;
}

function posterGrid(items: BaseItem[], demo: boolean): HTMLElement {
  const grid = el("div", { class: "grid" });
  for (const item of items) grid.append(posterButton(item, demo));
  return grid;
}

function posterButton(item: BaseItem, demo: boolean, onClick?: () => void): HTMLElement {
  const button = el("button", { class: "poster" });
  const src = demo ? demoPoster(item) : client?.imageUrl(item) ?? "";
  const img = el("img", { alt: item.Name, src });
  img.addEventListener("error", () => {
    img.replaceWith(el("div", { class: "ph" }));
  });
  button.append(img, el("span", {}, [item.Name]));
  button.addEventListener("click", () => {
    if (onClick) onClick();
    else go(`${demo ? "#/demo" : "#"}/item/${item.Id}`);
  });
  return button;
}

async function renderPlayer(id: string, demo: boolean): Promise<HTMLElement> {
  const item = demo ? demoItem(id) : await client!.getItem(id);
  const wrap = el("div", { class: "player", id: "player-view" });
  if (!item) {
    wrap.append(el("p", { class: "error" }, ["Title not found"]));
    return wrap;
  }

  const notice = el("div", { class: "card stack", id: "passenger-notice" }, [
    el("h2", {}, ["Passenger only"]),
    el("p", {}, ["Tesllyfin is for passengers. The driver must keep their eyes on the road."]),
    actionButton("Start playback", () => {
      notice.remove();
      void begin();
    }, "primary"),
    actionButton("Cancel", () => go(demo ? "#/demo/home" : "#/home")),
  ]);
  wrap.append(notice);

  const canvas = el("canvas", { id: "player-canvas" }) as HTMLCanvasElement;
  const subs = el("div", { class: "subs", id: "subtitle-overlay" });
  const overlay = el("div", { class: "overlay-msg", id: "player-overlay" }, ["Loading..."]);
  overlay.style.display = "none";
  const stage = el("div", { class: "stage" }, [canvas, subs, overlay]);
  const timeLabel = el("span", { id: "time-label" }, ["0:00"]);
  const seek = el("input", { class: "seek", id: "seek-bar", type: "range", min: "0", max: "1000", value: "0" }) as HTMLInputElement;
  const playBtn = el("button", { class: "icon-btn", id: "play-pause", html: icons.pause, "aria-label": "Pause" });
  const rewindBtn = el("button", { class: "skip-seek", id: "skip-back", "aria-label": `Back ${SKIP_SECONDS} seconds` }, [`-${SKIP_SECONDS}s`]);
  const forwardBtn = el("button", { class: "skip-seek", id: "skip-forward", "aria-label": `Forward ${SKIP_SECONDS} seconds` }, [`+${SKIP_SECONDS}s`]);
  const settingsBtn = el("button", { id: "player-settings" }, ["Settings"]);
  const skipBtn = el("button", { class: "skip-btn", id: "skip-segment" }, ["Skip Intro"]);
  skipBtn.style.display = "none";
  const backBtn = actionButton("Back", () => go(demo ? `#/demo/item/${id}` : `#/item/${id}`));
  backBtn.id = "player-back";
  const controls = el("div", { class: "controls" }, [
    el("div", { class: "left" }, [
      backBtn,
      playBtn,
      timeLabel,
    ]),
    el("div", { class: "right" }, [
      rewindBtn,
      forwardBtn,
      settingsBtn,
    ]),
  ]);
  const sheet = el("div", { class: "sheet", id: "player-sheet" });
  sheet.style.display = "none";

  let engine: PlayerEngine | null = null;
  let demoTimer: number | null = null;
  let demoTime = demo ? 0 : ticksToSeconds(item.UserData?.PlaybackPositionTicks);
  let demoDuration = ticksToSeconds(item.RunTimeTicks) || 120;
  let demoPaused = false;
  let userPaused = false;
  let seekingUi = false;
  let closed = false;
  const playbackSession = new PlaybackSession();
  const seekDebouncer = createSeekDebouncer();
  let cues: VttCue[] = [];
  let segments: MediaSegment[] = [];
  let playSessionId = "";
  let mediaSourceId = "";
  let progressTimer: number | null = null;
  let pageExit: PageExitTeardown | null = null;
  let nextEpisode: BaseItem | null = null;
  let quality = (loadQuality() as QualityId) || "medium";
  let audioStreams: MediaStream[] = [];
  let subtitleStreams: MediaStream[] = [];
  let selectedAudio: number | undefined;
  let selectedSub: number | undefined;
  let burnIn = false;

  const setOverlay = (text: string | null) => {
    overlay.textContent = text ?? "";
    overlay.style.display = text ? "flex" : "none";
  };

  const currentTime = () => (demo ? demoTime : engine?.currentTime ?? 0);
  const duration = () =>
    demo ? demoDuration : resolveDisplayDuration(ticksToSeconds(item.RunTimeTicks), engine?.getDuration() ?? 0);

  const updateUi = () => {
    const now = currentTime();
    const dur = duration() || 1;
    timeLabel.textContent = `${formatTime(now)} / ${formatTime(dur)}`;
    if (!seekingUi) seek.value = String(secondsToSlider(now, dur));
    const cue = cueAtTime(cues, now);
    subs.textContent = cue?.text ?? "";
    const active = segments.find((segment) => {
      const start = ticksToSeconds(segment.StartTicks);
      const end = ticksToSeconds(segment.EndTicks);
      return now >= start && now < end;
    });
    if (active) {
      skipBtn.style.display = "block";
      skipBtn.textContent = active.Type === "Outro" ? "Skip Credits" : active.Type === "Intro" ? "Skip Intro" : `Skip ${active.Type}`;
      skipBtn.onclick = () => {
        void seekTo(ticksToSeconds(active.EndTicks));
      };
    } else {
      skipBtn.style.display = "none";
    }
    if (nextEpisode && dur - now <= 20 && dur - now > 0) {
      setOverlay(`Next episode in ${Math.ceil(dur - now)}s`);
    }
  };

  const report = async (kind: "start" | "progress" | "stop", paused = false) => {
    if (demo || !client) return;
    const payload = {
      ItemId: item.Id,
      PlaySessionId: playSessionId,
      MediaSourceId: mediaSourceId,
      PositionTicks: secondsToTicks(currentTime()),
      IsPaused: paused,
      PlayMethod: "Transcode",
      CanSeek: true,
    };
    try {
      if (kind === "start") await client.reportPlaying(payload);
      else if (kind === "progress") await client.reportProgress(payload);
      else await client.reportStopped(payload);
    } catch {
      // Progress reporting should never crash playback.
    }
  };

  const teardownTranscode = async () => {
    if (demo || !client || !playSessionId) return;
    try {
      await client.stopEncoding(playSessionId);
    } catch {
      // ignore
    }
  };

  if (!demo && client) {
    pageExit = new PageExitTeardown({
      client,
      getSession: () => {
        if (closed || demo || !playSessionId) return null;
        return {
          demo,
          itemId: item.Id,
          mediaSourceId,
          playSessionId,
          positionTicks: secondsToTicks(currentTime()),
        };
      },
    });
    pageExit.attach();
  }

  const seekTo = async (seconds: number) => {
    const target = skipBy(seconds, 0, duration() || seconds);
    if (demo) {
      demoTime = target;
      updateUi();
      return;
    }
    if (closed) return;
    if (engine) {
      seekingUi = true;
      setOverlay("Buffering...");
      try {
        await engine.seek(target);
        if (userPaused) engine.pause();
        updateUi();
      } catch (error) {
        if (!closed && !isAbortError(error)) {
          await startRealPlayback(target);
        }
      } finally {
        seekingUi = false;
        updateUi();
      }
      return;
    }
    await startRealPlayback(target);
  };

  const queueSeek = (seconds: number) => {
    seekDebouncer.schedule(seconds, (target, generation) => {
      if (!seekDebouncer.isCurrent(generation) || closed) return;
      void seekTo(target);
    });
  };

  const startDemoPlayback = () => {
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d");
    const draw = () => {
      if (!ctx) return;
      ctx.fillStyle = "#102033";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#5ee0c5";
      ctx.fillRect(((demoTime * 80) % canvas.width), 280, 180, 24);
      ctx.fillStyle = "#f4f7fb";
      ctx.font = "48px sans-serif";
      ctx.fillText(item.Name, 64, 160);
      ctx.font = "28px sans-serif";
      ctx.fillText("Demo canvas playback", 64, 210);
    };
    draw();
    demoTimer = window.setInterval(() => {
      if (!demoPaused) demoTime += 0.25;
      if (demoTime >= demoDuration) demoTime = demoDuration;
      draw();
      updateUi();
    }, 250);
    cues = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:08.000\nDemo subtitle overlay\n");
    segments = demo && item.Id === "ep-1" ? demoSegments : [];
    nextEpisode = demo && item.Id === "ep-1" ? demoEpisodes[1] : null;
    setOverlay(null);
    playBtn.innerHTML = icons.pause;
  };

  const startRealPlayback = async (startSeconds: number) => {
    if (!client || closed) return;
    const op = playbackSession.begin();
    setOverlay("Starting transcode...");
    if (engine) {
      await engine.destroy();
      engine = null;
    }
    await teardownTranscode();
    if (!playbackSession.isCurrent(op.generation) || closed) return;
    const info = await client.playbackInfo(item.Id, {
      quality,
      startTimeTicks: secondsToTicks(startSeconds),
      audioStreamIndex: selectedAudio,
      subtitleStreamIndex: burnIn ? selectedSub : undefined,
      burnInSubtitles: burnIn,
      mediaSourceId: mediaSourceId || undefined,
    });
    if (!playbackSession.isCurrent(op.generation) || closed) {
      playSessionId = info.PlaySessionId;
      await teardownTranscode();
      return;
    }
    const source = info.MediaSources[0];
    if (!source?.TranscodingUrl) throw new Error("Jellyfin did not return an HLS transcode URL.");
    playSessionId = info.PlaySessionId;
    mediaSourceId = source.Id;
    audioStreams = (source.MediaStreams ?? []).filter((stream) => stream.Type === "Audio");
    subtitleStreams = (source.MediaStreams ?? []).filter((stream) => stream.Type === "Subtitle");
    const hlsUrl = client.resolveTranscodeUrl(source.TranscodingUrl);
    const nextEngine = new PlayerEngine({
      canvas,
      hlsUrl,
      headers: client.mediaHeaders(),
      startOffset: startSeconds,
      durationHint: resolveDisplayDuration(ticksToSeconds(item.RunTimeTicks), ticksToSeconds(source.RunTimeTicks)),
      onStatus: (status: PlayerStatus, detail) => {
        if (closed || !playbackSession.isCurrent(op.generation)) return;
        if (status === "reconnecting") setOverlay(detail || "Waiting to reconnect...");
        else if (status === "buffering" || status === "loading") setOverlay("Buffering...");
        else if (status === "error") setOverlay(detail || "Playback error");
        else if (status === "ended") void onEnded();
        else setOverlay(null);
      },
      onTime: () => updateUi(),
      onError: (error) => setOverlay(error.message),
    });
    engine = nextEngine;
    await nextEngine.start();
    if (!playbackSession.isCurrent(op.generation) || closed) {
      await nextEngine.destroy();
      if (engine === nextEngine) engine = null;
      return;
    }
    if (userPaused) nextEngine.pause();
    await report("start");
    if (progressTimer) window.clearInterval(progressTimer);
    progressTimer = window.setInterval(() => {
      void report("progress", userPaused);
    }, 10000);
    if (!burnIn && selectedSub != null && selectedSub >= 0) {
      const stream = subtitleStreams.find((entry) => entry.Index === selectedSub);
      if (stream && !isImageSubtitle(stream.Codec, stream.IsTextSubtitleStream)) {
        const text = await client.fetchText(client.subtitleUrl(item.Id, source.Id, selectedSub));
        cues = parseVtt(text);
      }
    } else {
      cues = [];
    }
    segments = await client.getMediaSegments(item.Id, op.signal);
    if (item.SeriesId) nextEpisode = await client.getNextEpisode(item.SeriesId, item.Id);
  };

  const onEnded = async () => {
    if (nextEpisode) {
      go(`${demo ? "#/demo" : "#"}/play/${nextEpisode.Id}`);
    }
  };

  const begin = async () => {
    wrap.append(stage, seek, skipBtn, controls, sheet);
    try {
      if (demo) startDemoPlayback();
      else await startRealPlayback(ticksToSeconds(item.UserData?.PlaybackPositionTicks));
    } catch (error) {
      if (closed || isAbortError(error)) return;
      setOverlay(error instanceof Error ? error.message : "Could not start playback");
    }
  };

  const setPausedUi = (paused: boolean) => {
    userPaused = paused;
    playBtn.innerHTML = paused ? icons.play : icons.pause;
    playBtn.setAttribute("aria-label", paused ? "Play" : "Pause");
  };

  playBtn.addEventListener("click", () => {
    if (demo) {
      demoPaused = !demoPaused;
      setPausedUi(demoPaused);
      return;
    }
    if (!engine) return;
    if (!userPaused) {
      engine.pause();
      setPausedUi(true);
      void report("progress", true);
    } else {
      void engine.play();
      setPausedUi(false);
    }
  });

  const previewSeek = () => {
    seekingUi = true;
    const dur = duration() || 1;
    const target = sliderToSeconds(Number(seek.value), dur);
    timeLabel.textContent = `${formatTime(target)} / ${formatTime(dur)}`;
  };
  const commitSeek = () => {
    const dur = duration() || 1;
    const target = sliderToSeconds(Number(seek.value), dur);
    seekingUi = false;
    queueSeek(target);
  };
  seek.addEventListener("pointerdown", () => {
    seekingUi = true;
  });
  seek.addEventListener("input", previewSeek);
  seek.addEventListener("change", commitSeek);
  seek.addEventListener("pointerup", () => {
    if (seekingUi) commitSeek();
  });

  rewindBtn.addEventListener("click", () => {
    queueSeek(skipBy(currentTime(), -SKIP_SECONDS, duration()));
  });
  forwardBtn.addEventListener("click", () => {
    queueSeek(skipBy(currentTime(), SKIP_SECONDS, duration()));
  });

  settingsBtn.addEventListener("click", () => {
    sheet.style.display = sheet.style.display === "none" ? "flex" : "none";
    sheet.replaceChildren();
    const qualitySelect = el("select", { id: "player-quality" }) as HTMLSelectElement;
    for (const tier of QUALITY_TIERS) {
      const option = el("option", { value: tier.id }, [tier.label]) as HTMLOptionElement;
      if (tier.id === quality) option.selected = true;
      qualitySelect.append(option);
    }
    qualitySelect.addEventListener("change", () => {
      quality = qualitySelect.value as QualityId;
      saveQuality(quality);
      if (!demo) void startRealPlayback(currentTime());
    });
    const audioSelect = el("select", { id: "audio-select" }) as HTMLSelectElement;
    audioSelect.append(el("option", { value: "" }, ["Default audio"]));
    for (const stream of audioStreams) {
      audioSelect.append(el("option", { value: String(stream.Index) }, [stream.DisplayTitle || stream.Language || `Audio ${stream.Index}`]));
    }
    audioSelect.addEventListener("change", () => {
      selectedAudio = audioSelect.value ? Number(audioSelect.value) : undefined;
      if (!demo) void startRealPlayback(currentTime());
    });
    const subSelect = el("select", { id: "subtitle-select" }) as HTMLSelectElement;
    subSelect.append(el("option", { value: "" }, ["Subtitles off"]));
    for (const stream of subtitleStreams) {
      subSelect.append(el("option", { value: String(stream.Index) }, [stream.DisplayTitle || stream.Language || `Subtitle ${stream.Index}`]));
    }
    subSelect.addEventListener("change", () => {
      selectedSub = subSelect.value ? Number(subSelect.value) : undefined;
      const stream = subtitleStreams.find((entry) => entry.Index === selectedSub);
      burnIn = Boolean(stream && isImageSubtitle(stream.Codec, stream.IsTextSubtitleStream));
      if (!demo) void startRealPlayback(currentTime());
    });
    sheet.append(
      el("strong", {}, ["Quality"]),
      qualitySelect,
      el("strong", {}, ["Audio"]),
      audioSelect,
      el("strong", {}, ["Subtitles"]),
      subSelect,
      actionButton("Restart Audio", () => {
        void engine?.restartAudio();
        setOverlay("Audio restarted");
        window.setTimeout(() => setOverlay(null), 1200);
      }, "primary"),
      el("p", { class: "muted" }, ["If the cabin stays silent, toggle the Camera app or hold the Bluetooth audio control, then tap Restart Audio."]),
    );
  });

  playerCleanup = async () => {
    closed = true;
    pageExit?.markStopped();
    pageExit = null;
    seekDebouncer.cancel();
    playbackSession.close();
    if (demoTimer) window.clearInterval(demoTimer);
    demoTimer = null;
    if (progressTimer) window.clearInterval(progressTimer);
    progressTimer = null;
    const activeEngine = engine;
    engine = null;
    if (!demo) {
      await report("stop", true);
      await teardownTranscode();
    }
    await activeEngine?.destroy();
  };

  return wrap;
}
