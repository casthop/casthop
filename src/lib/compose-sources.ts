export type ComposeTileRole = "main" | "cam";

/** Screen share and file playback sit in the large pane; cameras keep insertion order. */
export function orderedComposeIds(
  ids: readonly string[],
  roleOf: (id: string) => ComposeTileRole | undefined,
): string[] {
  const mains: string[] = [];
  const cams: string[] = [];
  for (const id of ids) {
    if (roleOf(id) === "main") mains.push(id);
    else cams.push(id);
  }
  return mains.concat(cams);
}
