import { describe, expect, it, vi } from "vitest";
import {
  createPendingAction,
  consumePendingAction,
  discardPendingAction,
  getPendingAction,
  listPendingActionIdsForUser,
  supersedePendingActionsForUser,
} from "@/lib/pendingActions";

// Covers the real-usage gap from the Dec 2026 "already handled" bug: a
// user approving a launch_campaign review card for an image Meta's ad
// creation (not the earlier /adimages upload) later rejected as out of
// spec, where a second proposal had, in the meantime, quietly replaced the
// one she was still looking at. Each test uses its own userId so tests in
// this file don't see each other's pending actions in the shared store.

function propose(userId: string, summary = "proposal") {
  return createPendingAction(userId, "launch_campaign", { summary }, summary, true);
}

describe("pendingActions", () => {
  it("can be looked up and then consumed exactly once", () => {
    const action = propose("user-1");
    expect(getPendingAction(action.id)?.id).toBe(action.id);

    const consumed = consumePendingAction(action.id);
    expect(consumed?.id).toBe(action.id);

    // Gone after consuming - a second confirm click (or a retried request)
    // must see it as missing, not execute it twice.
    expect(getPendingAction(action.id)).toBeUndefined();
    expect(consumePendingAction(action.id)).toBeUndefined();
  });

  it("expires after its TTL", () => {
    vi.useFakeTimers();
    try {
      const action = propose("user-2");
      expect(getPendingAction(action.id)).toBeDefined();

      vi.advanceTimersByTime(11 * 60 * 1000); // past the 10-minute TTL
      expect(getPendingAction(action.id)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("discardPendingAction is a no-op for an id that's already gone", () => {
    expect(() => discardPendingAction("does-not-exist")).not.toThrow();
  });

  it("lists only a given user's own pending action ids", () => {
    const mine = propose("user-3a");
    const someoneElses = propose("user-3b");

    const ids = listPendingActionIdsForUser("user-3a");
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(someoneElses.id);
  });

  it("supersede discards a user's other pending actions but keeps the one just created", () => {
    const userId = "user-4";
    const stale = propose(userId, "the card she was still looking at");
    const fresh = propose(userId, "what the conversation moved on to");

    // Mirrors app/api/chat/route.ts: once a new proposal exists this turn,
    // every pending action for this user other than the new one(s) is
    // superseded - the stale card can never be confirmed after this.
    supersedePendingActionsForUser(userId, [fresh.id]);

    expect(getPendingAction(stale.id)).toBeUndefined();
    expect(getPendingAction(fresh.id)?.id).toBe(fresh.id);
  });

  it("supersede never touches another user's pending actions", () => {
    const mine = propose("user-5a");
    const theirs = propose("user-5b");

    supersedePendingActionsForUser("user-5a", []);

    expect(getPendingAction(mine.id)).toBeUndefined();
    expect(getPendingAction(theirs.id)?.id).toBe(theirs.id);
  });

  it("keeps every action proposed together in the same turn - siblings are never superseded by each other", () => {
    const userId = "user-6";
    const first = propose(userId, "pause ad A");
    const second = propose(userId, "pause ad B");

    // Both created in what would be the same chat turn - the real caller
    // passes every id from that turn's batch as keepIds, not just the last.
    supersedePendingActionsForUser(userId, [first.id, second.id]);

    expect(getPendingAction(first.id)?.id).toBe(first.id);
    expect(getPendingAction(second.id)?.id).toBe(second.id);
  });
});
