import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CHUNK_SIZE } from "../../apps/demo/src/scene/chunks";
import {
  BOARDS,
  BOARD_SPACING,
  boardSpot,
} from "../../apps/demo/src/scene/boards";
import {
  KIT_KINDS,
  LANDMARK_KINDS,
  basaltGeometry,
  campGeometry,
  fenceGeometry,
  lampGeometry,
  planKit,
  windmillGeometry,
  type KitKind,
} from "../../apps/demo/src/scene/kit";
import { decodePng } from "../../apps/demo/src/scene/png";
import { ROAD_HALF_WIDTH, World } from "../../apps/demo/src/scene/terrain";

const world = new World(1337);

function plan(r = 6, from = 0, to = 40) {
  const all = [];
  for (let cz = from; cz < to; cz++)
    for (let cx = -r; cx <= r; cx++)
      all.push(...planKit(world, cx, cz, CHUNK_SIZE, 1));
  return all;
}

describe("prop kit", () => {
  it("builds every shape with colours, flat normals and the glow and spin tags", () => {
    for (const g of [
      basaltGeometry(11),
      fenceGeometry(),
      campGeometry(),
      lampGeometry(),
      windmillGeometry(),
    ]) {
      const n = g.getAttribute("position").count;
      expect(n % 3).toBe(0);
      expect(g.getAttribute("color").count).toBe(n);
      expect(g.getAttribute("normal").count).toBe(n);
    }
    const glows = (g: ReturnType<typeof lampGeometry>) =>
      Array.from(g.getAttribute("glow").array).some((v) => v > 0);
    expect(glows(lampGeometry())).toBe(true);
    expect(glows(campGeometry())).toBe(true);
    expect(glows(fenceGeometry())).toBe(false);
    expect(
      Array.from(windmillGeometry().getAttribute("spin").array).some(
        (v) => v > 0,
      ),
    ).toBe(true);
  });

  it("places the same props on a chunk every time", () => {
    expect(planKit(world, 2, 5, CHUNK_SIZE, 1)).toEqual(
      planKit(world, 2, 5, CHUNK_SIZE, 1),
    );
  });

  it("puts every kind somewhere along a few km of road, and nothing on the road itself", () => {
    const all = plan();
    const seen = new Set<KitKind>(all.map((p) => p.kind));
    // Landmarks (turbines, ramps, gantries...) come from planLandmarks, tested in road.test.ts.
    for (const k of KIT_KINDS)
      if (!(LANDMARK_KINDS as readonly string[]).includes(k))
        expect(seen.has(k), k).toBe(true);
    for (const p of all)
      expect(Math.abs(world.roadDistance(p.x, p.z))).toBeGreaterThan(
        ROAD_HALF_WIDTH + 1,
      );
  });

  it("keeps each prop inside the chunk that owns it", () => {
    for (const cz of [0, 3, 9]) {
      for (const cx of [-2, 0, 1]) {
        for (const p of planKit(world, cx, cz, CHUNK_SIZE, 1)) {
          expect(p.x).toBeGreaterThanOrEqual(cx * CHUNK_SIZE);
          expect(p.x).toBeLessThan((cx + 1) * CHUNK_SIZE);
          expect(p.z).toBeGreaterThanOrEqual(cz * CHUNK_SIZE);
          expect(p.z).toBeLessThan((cz + 1) * CHUNK_SIZE);
        }
      }
    }
  });
});

describe("Md's boards", () => {
  it("takes turns along the road, beside it, facing back towards the jeep", () => {
    const seen = [0, 1, 2].map((n) => boardSpot(world, n).board.id);
    expect(new Set(seen).size).toBe(3);
    for (let n = -3; n < 12; n++) {
      const s = boardSpot(world, n);
      expect(boardSpot(world, n + 3).board.id).toBe(s.board.id);
      expect(Math.abs(world.roadDistance(s.x, s.z))).toBeGreaterThan(8);
      expect(Math.cos(s.yaw)).toBeLessThan(0); // faces -z, where the jeep comes from
    }
    expect(boardSpot(world, 1).z - boardSpot(world, 0).z).toBe(BOARD_SPACING);
  });

  it("links only to Md's own pages", () => {
    expect(BOARDS.map((b) => b.url)).toEqual([
      "https://mosabbir.tech",
      "https://www.youtube.com/@mister_code.76",
      "https://www.instagram.com/mister_code.76",
    ]);
  });

  it("reads the board pictures without a canvas", async () => {
    const png = readFileSync(
      new URL("../../apps/demo/src/scene/assets/boards.png", import.meta.url),
    );
    const px = await decodePng(png);
    expect([px.width, px.height]).toEqual([1024, 1536]);
    // Bottom row first: the bottom-left is the Instagram panel's warm corner; the top row is the site's cream.
    const at = (x: number, y: number) =>
      Array.from(
        px.data.subarray((y * px.width + x) * 4, (y * px.width + x) * 4 + 4),
      );
    expect(at(512, 1536 - 100)[3]).toBe(255);
    const top = at(300, 1536 - 120);
    expect(top[0]).toBeGreaterThan(230); // cream
    const yt = at(500, 768 + 200);
    expect(yt[0]).toBeGreaterThan(200);
    expect(yt[1]).toBeLessThan(80); // red
  });
});
