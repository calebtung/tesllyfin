export type McuKind = "MCU2" | "MCU3" | "unknown";

export function detectMcu(renderer: string): McuKind {
  const value = renderer.toLowerCase();
  if (!value) return "unknown";
  if (
    value.includes("amd") ||
    value.includes("radeon") ||
    value.includes("ryzen") ||
    value.includes("navi")
  ) {
    return "MCU3";
  }
  if (
    value.includes("intel") ||
    value.includes("hd graphics") ||
    value.includes("uhd") ||
    value.includes("atom") ||
    value.includes("mesa")
  ) {
    return "MCU2";
  }
  return "unknown";
}

export function readWebGlRenderer(): { renderer: string; vendor: string } {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
  if (!gl || !(gl instanceof WebGLRenderingContext)) {
    return { renderer: "WebGL unavailable", vendor: "" };
  }
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = ext
    ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "")
    : String(gl.getParameter(gl.RENDERER) ?? "");
  const vendor = ext
    ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) ?? "")
    : String(gl.getParameter(gl.VENDOR) ?? "");
  return { renderer, vendor };
}
