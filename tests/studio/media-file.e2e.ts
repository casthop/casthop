import { describe, surfaceOf } from "@e2e-dev/web";
import { expect } from "e2e";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { studioEngine } from "../../e2e.config.ts";
import { test } from "./fixtures.ts";

const fixture = join(dirname(fileURLToPath(import.meta.url)), "fixtures/color.webm");

function hostPage(): Page {
  const live = surfaceOf(studioEngine);
  if (!live) throw new Error("studio engine has no Playwright surface");
  return live.page();
}

describe("media file on stage", { session: "host" }, () => {
  test("plays a WebM on the screen layout with pause and stop", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    await expect(screen.getByRole("button", "Media")).toBeVisible();
    await expect(screen.getByRole("button", "Pause")).not.toBeVisible();

    const page = hostPage();
    await page.getByTestId("media-clip-file").setInputFiles(fixture);

    await expect(screen.getByRole("button", "Screen + cams")).toHaveAttribute("aria-pressed", "true");
    await expect(screen.getByRole("button", "Pause")).toBeVisible();
    await expect(screen.getByRole("button", "Stop")).toBeVisible();
    await expect(screen.getByText("color")).toBeVisible();
    await page.waitForFunction(() => {
      const videos = Array.from(document.querySelectorAll(".program video")) as HTMLVideoElement[];
      return videos.some((video) => video.videoWidth > 0);
    });

    await screen.getByRole("button", "Pause").click();
    await expect(screen.getByRole("button", "Play")).toBeVisible();
    await screen.getByRole("button", "Play").click();
    await expect(screen.getByRole("button", "Pause")).toBeVisible();

    await screen.getByRole("button", "Stop").click();
    await expect(screen.getByRole("button", "Pause")).not.toBeVisible();
    await expect(screen.getByRole("button", "Stop")).not.toBeVisible();
  });

  test("rejects a non-video file", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    const page = hostPage();
    await page.getByTestId("media-clip-file").setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not a video"),
    });
    await expect(screen.getByText("Use an MP4 or WebM file")).toBeVisible();
    await expect(screen.getByRole("button", "Pause")).not.toBeVisible();
  });
});
