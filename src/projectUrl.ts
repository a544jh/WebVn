const PROJECT_PARAM = "project"

// The directory rather than the manifest's id, because a project whose manifest does not parse has no id.
export const projectInUrl = (href: string): string | null => {
  const directory = new URL(href).searchParams.get(PROJECT_PARAM)
  return directory === null || directory === "" ? null : directory
}

export const urlForProject = (href: string, directory: string | null): string => {
  const url = new URL(href)
  if (directory === null) url.searchParams.delete(PROJECT_PARAM)
  else url.searchParams.set(PROJECT_PARAM, directory)
  return url.href
}

export interface Navigation {
  readonly current: () => string | null
  readonly push: (directory: string | null) => void
  readonly replace: (directory: string | null) => void
  // The handler gets no value: the URL may have moved again by the time it acts, so read `current()` then.
  readonly onNavigate: (handler: () => void) => void
}

export const browserNavigation = (): Navigation => ({
  current: () => projectInUrl(location.href),
  push: (directory) => history.pushState(null, "", urlForProject(location.href, directory)),
  replace: (directory) => history.replaceState(null, "", urlForProject(location.href, directory)),
  onNavigate: (handler) => window.addEventListener("popstate", () => handler()),
})
