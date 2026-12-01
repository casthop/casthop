import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "./fixtures.ts";

describe("studio chat", { session: "host" }, () => {
  test("sends a studio comment and pins it on the preview", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    await screen.getByRole("button", "Chat").click();
    await expect(screen.getByRole("heading", "Chat")).toBeVisible();

    await screen.getByLabel("Studio chat").fill("hello booth");
    await screen.getByRole("button", "Send chat").click();
    await expect(screen.getByText("hello booth")).toBeVisible();

    await screen.getByText("hello booth").hover();
    await screen.getByRole("button", "Pin this comment").click();
    await expect(screen.getByRole("button", "Unpin comment")).toBeVisible();
    await expect(screen.getByRole("status", "Pinned comment from Host")).toBeVisible();

    await expect(screen.getByRole("button", "All messages")).toBeVisible();
    await screen.getByRole("button", "Alerts only").click();
    await expect(screen.getByText("No Super Chats, memberships, or subs yet.")).toBeVisible();
    await expect(screen.getByText("hello booth")).not.toBeVisible();
    await screen.getByRole("button", "Comments only").click();
    await expect(screen.getByText("hello booth")).toBeVisible();
  });

  test("alerts show a marker and the filter hides comments", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}?shot=chat`);
    await expect(screen.getByRole("heading", "Chat")).toBeVisible();
    await expect(screen.getByText("Super Chat $5.00")).toBeVisible();
    await expect(screen.getByText("Keep going!")).toBeVisible();
    await expect(screen.getByText("Audio sounds good from here.")).toBeVisible();

    await screen.getByRole("button", "Alerts only").click();
    await expect(screen.getByText("Keep going!")).toBeVisible();
    await expect(screen.getByText("Audio sounds good from here.")).not.toBeVisible();

    await screen.getByText("Keep going!").hover();
    await screen.getByRole("button", "Pin this comment").click();
    await expect(screen.getByRole("status", /Pinned comment from mia/)).toBeVisible();
    await expect(screen.getByText("$5.00", { exact: false })).toBeVisible();

    await screen.getByRole("button", "Comments only").click();
    await expect(screen.getByText("Audio sounds good from here.")).toBeVisible();
    await expect(screen.getByText("Keep going!")).not.toBeVisible();
  });
});
