import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";

describe("api tokens", { session: "host" }, () => {
  test("creates and revokes a token on the home page", async ({ app, screen }) => {
    await app.open("/");
    await expect(screen.getByRole("heading", "API tokens")).toBeVisible();

    await screen.getByLabel("Label").fill("Cursor");
    await screen.getByRole("button", "Create token").click();

    await expect(
      screen.getByText("Copy this token now. It will not be shown again.", { exact: false }),
    ).toBeVisible();
    await expect(screen.getByText("Cursor")).toBeVisible();
    await expect(screen.getByRole("button", "Revoke")).toBeVisible();

    await screen.getByRole("button", "Revoke").click();
    await expect(screen.getByRole("button", "Revoke")).not.toBeVisible();
  });
});
