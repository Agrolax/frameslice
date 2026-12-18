/**
 * Which graphics chip the browser drew with, and whether it is a software
 * renderer (the CPU pretending to be a GPU). A software renderer runs this
 * scene at one or two frames a second, so the page says so instead of letting
 * the numbers look like the scheduler's fault.
 */
export interface GpuInfo {
  /** Chip or driver name as the browser reports it, or null when it hides it. */
  name: string | null;
  /** True for SwiftShader, llvmpipe, lavapipe, WARP and other CPU renderers. */
  software: boolean;
}

const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|microsoft basic|warp/i;

interface AdapterInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  isFallbackAdapter?: boolean;
}

/** Placeholders that privacy-minded browsers (Brave, Firefox resist-fingerprinting) report instead of the chip. */
const MASKED = /^(brave|webkit webgl|webkit|mozilla|google inc\.?|generic renderer)$/i;

/** The chip name, or null when the browser hid it behind a placeholder. */
export function realName(name: string | null): string | null {
  const n = name?.trim();
  return n && !MASKED.test(n) ? n : null;
}

export function isSoftwareName(name: string | null): boolean {
  return !!name && SOFTWARE.test(name);
}

/** Joins the parts of a WebGPU adapter's info into one readable name. */
export function adapterName(info: AdapterInfoLike | null | undefined): string | null {
  if (!info) return null;
  const desc = info.description?.trim();
  if (desc) return desc;
  const parts = [info.vendor, info.architecture, info.device].map(s => s?.trim()).filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

export function gpuInfo(backend: unknown): GpuInfo {
  const b = backend as {
    device?: { adapterInfo?: AdapterInfoLike };
    gl?: WebGL2RenderingContext;
  };
  const info = b.device?.adapterInfo;
  if (info) {
    const name = realName(adapterName(info));
    return { name, software: info.isFallbackAdapter === true || isSoftwareName(name) };
  }
  const gl = b.gl;
  if (gl) {
    let name: string | null = null;
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      name = realName(String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''));
    } catch {
      name = null;
    }
    return { name, software: isSoftwareName(name) };
  }
  return { name: null, software: false };
}
