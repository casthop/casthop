export type ComposeTileRole = "main" | "cam" | "hold";

/** Screen share and file playback sit in the large pane; cameras keep insertion order. */
export function orderedComposeIds(
  ids: readonly string[],
  roleOf: (id: string) => ComposeTileRole | undefined,
): string[] {
  const mains: string[] = [];
  const cams: string[] = [];
  for (const id of ids) {
    const role = roleOf(id);
    if (role === "hold") continue;
    if (role === "main") mains.push(id);
    else cams.push(id);
  }
  return mains.concat(cams);
}
