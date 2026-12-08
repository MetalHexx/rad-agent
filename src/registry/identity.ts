/** The `owner/name` a remote URL points at, from the forms a person's own clone can carry. */

const SEGMENT = String.raw`([^/\s?#]+)`;
const HOST = String.raw`[^/\s:?#@]+`;
const USERINFO = String.raw`(?:[^/\s?#]*@)?`;
const PORT = String.raw`(?::\d*)?`;
const WEB_URL = new RegExp(String.raw`^(?:https?|ssh):\/\/${USERINFO}${HOST}${PORT}\/${SEGMENT}\/${SEGMENT}\/?$`, "i");
// The host needs two characters so a Windows drive path such as `C:/x/y` is not read as a remote.
const SCP_LIKE = new RegExp(String.raw`^(?:[^@/\s]+@)?[^:/\s]{2,}:${SEGMENT}\/${SEGMENT}$`);

const usable = (segment: string): boolean => segment !== "" && segment !== "." && segment !== "..";

/** Lower-case `owner/name` for an https, http, ssh or scp-like remote URL on any host, or undefined. */
export function remoteIdentity(url: string): string | undefined {
  const match = WEB_URL.exec(url) ?? SCP_LIKE.exec(url);
  if (!match) return undefined;
  const owner = match[1]!;
  const name = match[2]!.replace(/\.git$/i, "");
  if (!usable(owner) || !usable(name)) return undefined;
  return `${owner}/${name}`.toLowerCase();
}
