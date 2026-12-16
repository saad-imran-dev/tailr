// A request that changes something on this machine through a route that must
// not be triggered by a web page (the mailbox sync) has to carry this header.
// A page on another site cannot add a custom header to a request without a CORS
// preflight, which the route does not answer, so the header is proof that the
// request was made by code that is allowed to set it: this app's own pages, or a
// command run by the owner. The page and the route both take the name and the
// value from here.
export const ACTION_HEADER = "x-tailr-action"
export const SYNC_ACTION = "sync"

export const syncHeaders: Record<string, string> = {
  [ACTION_HEADER]: SYNC_ACTION,
}

export const hasAction = (req: Request, action: string): boolean =>
  req.headers.get(ACTION_HEADER) === action
