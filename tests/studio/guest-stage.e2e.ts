import { describe, surfaceOf } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import type { BrowserContext, Page } from "playwright-core";
import { studioEngine } from "../../e2e.config.ts";
import { test } from "./fixtures.ts";
import { expectStageVideo, holdStudioTokenAfterJoin } from "./helpers.ts";

let guestContext: BrowserContext | undefined;

test.afterEach(async () => {
  await guestContext?.close();
  guestContext = undefined;
});

function hostPage(): Page {
  const live = surfaceOf(studioEngine);
  if (!live) throw new Error("studio engine has no Playwright surface");
  return live.page();
}

async function openGuest(joinUrl: string): Promise<Page> {
  const live = surfaceOf(studioEngine);
  if (!live) throw new Error("studio engine has no Playwright surface");
  const chrome = live.context().browser();
  if (!chrome) throw new Error("host context has no browser");
  guestContext = await chrome.newContext({ permissions: ["camera", "microphone"] });
  const guest = await guestContext.newPage();
  await guest.goto(joinUrl);
  await guest.getByRole("heading", { name: "Join the studio" }).waitFor();
  return guest;
}

async function expectPreflight(guest: Page): Promise<void> {
  await guest.getByText("Camera working").waitFor();
  await guest.getByText("Microphone picking up audio").waitFor();
  await guest.getByText("Connection check").waitFor();
  await guest.getByRole("button", { name: "Join backstage" }).waitFor();
}

async function inviteUrl(screen: Screen): Promise<string> {
  await expect(screen.getByRole("button", "Settings")).toBeVisible();
  await screen.getByRole("button", "Invite guest").click();
  await expect(screen.getByRole("heading", "Invite guest")).toBeVisible();
  const joinUrl = await screen.getByLabel("Reusable guest link").inputValue();
  await screen.getByRole("button", "Done").click();
  return joinUrl;
}

describe("guest invite and stage", { session: "host" }, () => {
  test("creates a one-time guest link in the invite dialog", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    await expect(screen.getByRole("button", "Invite guest")).toBeVisible();
    await screen.getByRole("button", "Invite guest").click();
    await expect(screen.getByRole("heading", "Invite guest")).toBeVisible();
    await expect(screen.getByLabel("Reusable guest link")).toBeVisible();
    await screen.getByRole("button", "Create").click();
    const once = await screen.getByLabel("Copy now. This will not be shown again.").inputValue();
    expect(once).toMatch(/\/join\/.+\?i=/);
  });

  test("invites a guest in a second browser and puts them on stage", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    const joinUrl = await inviteUrl(screen);

    const guest = await openGuest(joinUrl);
    await expectPreflight(guest);
    await guest.getByLabel("Your name").fill("Ada");
    await guest.getByRole("button", { name: "Join backstage" }).click();
    await guest.getByText("Backstage — waiting for the host").waitFor({ timeout: 60_000 });

    await expect(screen.getByRole("button", "Add Ada to stage")).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByText("Backstage")).toBeVisible();
    await screen.getByRole("button", "Add Ada to stage").click();

    await expect(screen.getByRole("button", "Add Ada to stage")).not.toBeVisible({ timeout: 30_000 });
    await expect(screen.getByText("Ada")).toBeVisible();
    await guest.getByText("You are on stage").waitFor({ timeout: 30_000 });
    await expectStageVideo(hostPage(), "Host");
    await expectStageVideo(hostPage(), "Ada");

    const talk = hostPage().getByRole("button", { name: "Hold to talk to Ada (T)" });
    await talk.waitFor({ timeout: 15_000 });
    await expect(screen.getByRole("button", "Hold to talk to Ada (T)")).toBeVisible();
    await talk.hover();
    await hostPage().mouse.down();
    await guest.getByText("Producer is talking").waitFor({ timeout: 15_000 });
    if ((await guest.getByRole("button", { name: "Hold to talk to Ada (T)" }).count()) > 0) {
      throw new Error("guest can start talkback");
    }
    await hostPage().mouse.up();
    await guest.getByText("Producer is talking").waitFor({ state: "hidden", timeout: 15_000 });

    await expect(screen.getByRole("meter", "Microphone level for Ada")).toBeVisible();
    if ((await guest.getByRole("meter", { name: "Microphone level" }).count()) > 0) {
      throw new Error("guest can see host mic meters");
    }
    await hostPage().evaluate(async (studioId) => {
      const res = await fetch(`/api/studios/${studioId}`, { credentials: "same-origin" });
      const state = (await res.json()) as { participants: Array<{ identity: string; name: string }> };
      const ada = state.participants.find((p) => p.name === "Ada");
      if (!ada) throw new Error("Ada is not in the studio");
      const asked = await fetch(`/api/studios/${studioId}/mic-change`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: ada.identity, on: true }),
      });
      if (!asked.ok) throw new Error(await asked.text());
    }, studio.id);
    await guest.getByText("Pick a microphone").waitFor({ timeout: 15_000 });
    await guest.getByRole("button", { name: "Use this mic" }).waitFor();
    if ((await guest.getByRole("button", { name: "Change mic" }).count()) > 0) {
      throw new Error("guest can send a change-mic request");
    }
  });

  test("adding a guest to stage before they connect still shows their video", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    const joinUrl = await inviteUrl(screen);

    const guest = await openGuest(joinUrl);
    const releaseToken = await holdStudioTokenAfterJoin(guest);
    await guest.getByLabel("Your name").fill("Ada");
    await guest.getByRole("button", { name: "Join backstage" }).click();
    await guest.waitForURL(/\/studio\//, { timeout: 30_000 });

    await expect(screen.getByRole("button", "Add Ada to stage")).toBeVisible({ timeout: 30_000 });
    await screen.getByRole("button", "Add Ada to stage").click();
    await expect(screen.getByRole("button", "Add Ada to stage")).not.toBeVisible({ timeout: 30_000 });
    await expect(screen.getByText("Ada")).toBeVisible();

    releaseToken();
    await guest.getByText("You are on stage").waitFor({ timeout: 60_000 });
    await expectStageVideo(hostPage(), "Ada");
  });
});
