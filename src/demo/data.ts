import type { BaseItem, MediaSegment } from "../jellyfin/types";

export const DEMO_POSTER = (label: string, hue: number) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450"><rect width="300" height="450" fill="hsl(${hue} 40% 18%)"/><rect x="18" y="18" width="264" height="414" rx="16" fill="hsl(${hue} 45% 28%)"/><text x="150" y="230" text-anchor="middle" fill="#f4f7fb" font-size="28" font-family="sans-serif">${label}</text></svg>`,
  )}`;

export const demoLibraries: BaseItem[] = [
  { Id: "lib-movies", Name: "Movies", CollectionType: "movies", Type: "CollectionFolder" },
  { Id: "lib-shows", Name: "Shows", CollectionType: "tvshows", Type: "CollectionFolder" },
];

export const demoMovies: BaseItem[] = [
  { Id: "movie-1", Name: "Night Drive", Type: "Movie", ProductionYear: 2024, RunTimeTicks: 54_000_000_000, Overview: "A quiet highway after midnight.", ImageTags: { Primary: "x" } },
  { Id: "movie-2", Name: "Signal Hill", Type: "Movie", ProductionYear: 2022, RunTimeTicks: 63_000_000_000, Overview: "A radio tower and a missing logbook.", ImageTags: { Primary: "x" } },
];

export const demoShows: BaseItem[] = [
  { Id: "show-1", Name: "Cabin Lights", Type: "Series", ProductionYear: 2023, Overview: "A family maps forgotten roads.", ImageTags: { Primary: "x" } },
];

export const demoSeasons: BaseItem[] = [
  { Id: "season-1", Name: "Season 1", Type: "Season", IndexNumber: 1, SeriesId: "show-1" },
];

export const demoEpisodes: BaseItem[] = [
  { Id: "ep-1", Name: "Mile Marker", Type: "Episode", SeriesName: "Cabin Lights", SeriesId: "show-1", SeasonId: "season-1", ParentIndexNumber: 1, IndexNumber: 1, RunTimeTicks: 24_000_000_000, UserData: { PlaybackPositionTicks: 0 } },
  { Id: "ep-2", Name: "Paper Map", Type: "Episode", SeriesName: "Cabin Lights", SeriesId: "show-1", SeasonId: "season-1", ParentIndexNumber: 1, IndexNumber: 2, RunTimeTicks: 24_000_000_000 },
];

export const demoResume: BaseItem[] = [
  { ...demoEpisodes[0], UserData: { PlaybackPositionTicks: 0, PlayedPercentage: 12 } },
];

export const demoNextUp: BaseItem[] = [demoEpisodes[1]];
export const demoLatest: BaseItem[] = [demoMovies[0], demoShows[0], demoMovies[1]];

export const demoSegments: MediaSegment[] = [
  { Id: "seg-intro", ItemId: "ep-1", Type: "Intro", StartTicks: 50_000_000, EndTicks: 200_000_000 },
  { Id: "seg-outro", ItemId: "ep-1", Type: "Outro", StartTicks: 220_000_000, EndTicks: 240_000_000 },
];

export function demoItem(id: string): BaseItem | undefined {
  return [...demoMovies, ...demoShows, ...demoSeasons, ...demoEpisodes, ...demoLibraries].find((item) => item.Id === id);
}

export function demoPoster(item: BaseItem): string {
  const hue = Math.abs(hash(item.Id)) % 360;
  return DEMO_POSTER(item.Name.slice(0, 12), hue);
}

function hash(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = (h * 31 + value.charCodeAt(i)) | 0;
  return h;
}
