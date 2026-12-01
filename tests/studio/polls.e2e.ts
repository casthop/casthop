import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "./fixtures.ts";

describe("studio polls", { session: "host" }, () => {
  test("starts a poll, counts a studio chat vote, and shows the results bar", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    await screen.getByRole("button", "Polls").click();
    await expect(screen.getByRole("heading", "Polls")).toBeVisible();

    await screen.getByLabel("Question").fill("Pizza or salad?");
    await screen.getByLabel("Option 1").fill("Pizza");
    await screen.getByLabel("Option 2").fill("Salad");
    await screen.getByRole("button", "Start poll").click();
    await expect(screen.getByText("Pizza or salad?")).toBeVisible();
    await expect(screen.getByText("Open", { exact: false })).toBeVisible();

    await screen.getByRole("button", "Show poll on the stream").click();
    await expect(screen.getByRole("status", "Poll")).toBeVisible();

    await screen.getByRole("button", "Chat").click();
    await screen.getByLabel("Studio chat").fill("1");
    await screen.getByRole("button", "Send chat").click();

    await screen.getByRole("button", "Polls").click();
    await expect(screen.getByText("1 vote", { exact: false })).toBeVisible();

    await screen.getByRole("button", "End poll").click();
    await expect(screen.getByText("Ended", { exact: false })).toBeVisible();
    await expect(screen.getByRole("link", "CSV")).toBeVisible();
  });
});
