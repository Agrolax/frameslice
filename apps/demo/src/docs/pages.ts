/**
 * The pages of /docs: markdown files from the repo's docs/ folder, bundled at
 * build time so the site needs no server to read them.
 */
import vs from '../../../../docs/webgl2-vs-webgpu.md?raw';
import webgl2 from '../../../../docs/webgl2.md?raw';
import webgpu from '../../../../docs/webgpu.md?raw';
import guide from '../../../../docs/guide.md?raw';
import report from '../../../../docs/report.md?raw';
import technicalNotes from '../../../../docs/technical-notes.md?raw';

export interface DocPage {
  slug: string;
  title: string;
  /** One line under the title in the list. */
  blurb: string;
  markdown: string;
}

export const PAGES: readonly DocPage[] = [
  { slug: 'report', title: 'Report', blurb: 'The course report: challenges in STAR form, results and the demo video', markdown: report },
  { slug: 'technical-notes', title: 'Technical notes', blurb: 'The full report: all 11 challenges, every benchmark table and the limits', markdown: technicalNotes },
  { slug: 'webgl2-vs-webgpu', title: 'WebGL 2 vs WebGPU', blurb: 'The two APIs side by side, and which one each number came from', markdown: vs },
  { slug: 'webgl2', title: 'WebGL 2', blurb: 'The state machine, GLSL, fences and timer queries', markdown: webgl2 },
  { slug: 'webgpu', title: 'WebGPU', blurb: 'Pipelines, WGSL, compute, and why it crawls on Linux with a GL compositor', markdown: webgpu },
  { slug: 'guide', title: 'Code guide', blurb: 'Where every OS idea lives in the code', markdown: guide },
];

export function pageFor(slug: string | undefined): DocPage {
  return PAGES.find(p => p.slug === slug) ?? PAGES[0]!;
}
