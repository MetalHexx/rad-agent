import { describe, expect, it } from "vitest";
import { putUp, sendBack } from "../../../src/work/decide.js";
import { fetchBoard } from "../../../src/work/board.js";
import { BOARD_PULLS, ITEM } from "../../../src/work/queries.js";
import { startWork } from "../../../src/work/save.js";
import { DAY, read, seed, setup } from "./harness.js";

const operations = (h: ReturnType<typeof setup>) => h.world.requests.filter((r) => r.operation !== undefined).map((r) => r.operation);

describe("fetchBoard", () => {
  it("reads as many reviews as one item does, so a list and an item cannot disagree on the state", () => {
    const window = (query: string): string | undefined => /reviews\(last: (\d+)\)/.exec(query)?.[1];
    expect(window(BOARD_PULLS)).toBe(window(ITEM));
  });

  it("shows an owner everything waiting, oldest first, and the rest as active, newest change first", async () => {
    const h = setup();
    await seed(h, "2026-12-10-first", { author: "erin-ng" });
    await seed(h, "2026-12-11-second", { author: "sam-ortiz" });
    await seed(h, "2026-12-12-third", { author: "erin-ng" });
    h.as("dana-reyes");
    await sendBack(await read(h, "2026-12-12-third"), ["Point"], h.env());
    await seed(h, "2026-12-13-dana-draft", { author: "dana-reyes", up: false });
    await seed(h, "2026-12-14-erin-draft", { author: "erin-ng", up: false });

    const board = await fetchBoard(h.src);
    expect(board.team).toMatchObject({ login: "dana-reyes", productOwner: true });
    expect(board.waitingForMe.map((item) => [item.id, item.state])).toEqual([["2026-12-10-first", "waiting"], ["2026-12-11-second", "waiting"]]);
    expect(board.active.map((item) => [item.id, item.state])).toEqual([["2026-12-13-dana-draft", "draft"], ["2026-12-12-third", "sent-back"]]);
    expect(board.more).toBe(0);
    expect(board.waitingForMe[0]).toMatchObject({ title: "2026-12-10-first", author: "erin-ng", pull: 1, comments: 0 });
  });

  it("shows anyone else their own sent-back ones, and everything else open as active", async () => {
    const h = setup();
    await seed(h, "2026-12-10-first", { author: "erin-ng" });
    await seed(h, "2026-12-11-second", { author: "sam-ortiz" });
    h.as("dana-reyes");
    await sendBack(await read(h, "2026-12-10-first"), ["Point"], h.env());
    await sendBack(await read(h, "2026-12-11-second"), ["Point"], h.env());

    h.as("erin-ng");
    const board = await fetchBoard(h.src);
    expect(board.team.productOwner).toBe(false);
    expect(board.waitingForMe.map((item) => item.id)).toEqual(["2026-12-10-first"]);
    expect(board.active.map((item) => item.id)).toEqual(["2026-12-11-second"]);
  });

  it("skips the second and third requests without drafts, and then shows none", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "A draft", body: "Text\n" }, DAY);
    expect(started.ok).toBe(true);
    h.world.requests.length = 0;
    const quick = await fetchBoard(h.src, { drafts: false });
    expect(quick.active).toEqual([]);
    expect(operations(h)).toEqual(["Board"]);

    h.world.requests.length = 0;
    const full = await fetchBoard(h.src);
    expect(full.active.map((item) => item.state)).toEqual(["draft"]);
    expect(operations(h)).toEqual(["Board", "Board", "Texts"]);
  });

  it("lets a draft that was put up be an open item, not a draft too", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "A draft", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    await putUp(started.item, h.env());
    const board = await fetchBoard(h.src);
    expect(board.active.map((item) => item.state)).toEqual(["waiting"]);
  });

  it("stays within its limits with 130 open items, and says what it left out", async () => {
    const h = setup();
    for (let i = 0; i < 130; i += 1) await seed(h, `2026-01-${String(1 + (i % 28)).padStart(2, "0")}-item-${i}`, { author: "erin-ng" });
    h.as("dana-reyes");
    h.world.requests.length = 0;
    const board = await fetchBoard(h.src);
    expect(board.waitingForMe).toHaveLength(100);
    expect(board.more).toBe(30);
    expect(operations(h)).toEqual(["Board", "Board"]);
    const quick = await fetchBoard(h.src, { drafts: false });
    expect(quick.waitingForMe).toHaveLength(100);
    expect(quick.more).toBe(30);
  });

  it("says nothing is left out for exactly 100", async () => {
    const h = setup();
    for (let i = 0; i < 100; i += 1) await seed(h, `2026-02-${String(1 + (i % 28)).padStart(2, "0")}-item-${i}`);
    h.as("dana-reyes");
    expect(await fetchBoard(h.src)).toMatchObject({ more: 0 });
  });
});
