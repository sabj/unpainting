// Does a text carry this machine's home folder or user name? The name counts as a whole word only, so a user
// called ann is not found in "annual" or "announce".
import os from 'node:os';

export function carriesMachine(text, home = os.homedir(), user = os.userInfo().username) {
  if (home && text.includes(home)) return true;
  if (!user) return false;
  const name = user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${name}($|[^A-Za-z0-9_])`).test(text);
}
