export const loadAllOf = async (
  paths: string[],
  failed: Set<string>,
  load: (path: string) => Promise<void>
): Promise<string[]> => {
  await Promise.all(
    paths
      .filter((path) => !failed.has(path))
      .map((path) =>
        load(path).catch(() => {
          failed.add(path)
        })
      )
  )
  return paths.filter((path) => failed.has(path))
}
