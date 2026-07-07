/**
 * Tokenize the free-text "extra args" box shell-words style: whitespace
 * splits, single/double quotes group, backslash escapes (outside single
 * quotes). We never pass anything through a shell — commands are argv
 * arrays by construction — this only mirrors familiar quoting so users can
 * paste things like: -x265-params "aq-mode=3:psy-rd=2.0"
 */
/** render an argv as a copy-pasteable shell command (POSIX quoting) */
export function shellQuote(argv: string[]): string {
  return argv
    .map((a) => (/^[A-Za-z0-9_@%+=:,.\/-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    .join(' ');
}

export function tokenizeArgs(input: string): string[] {
  const out: string[] = [];
  let cur = '';
  let started = false;
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (started) {
        out.push(cur);
        cur = '';
        started = false;
      }
      i++;
    } else if (ch === "'") {
      started = true;
      i++;
      const end = input.indexOf("'", i);
      if (end === -1) throw new Error('unterminated single quote in extra args');
      cur += input.slice(i, end);
      i = end + 1;
    } else if (ch === '"') {
      started = true;
      i++;
      while (i < n && input[i] !== '"') {
        if (input[i] === '\\' && i + 1 < n && (input[i + 1] === '"' || input[i + 1] === '\\')) {
          cur += input[i + 1];
          i += 2;
        } else {
          cur += input[i];
          i++;
        }
      }
      if (i >= n) throw new Error('unterminated double quote in extra args');
      i++; // closing quote
    } else if (ch === '\\') {
      if (i + 1 >= n) throw new Error('trailing backslash in extra args');
      started = true;
      cur += input[i + 1];
      i += 2;
    } else {
      started = true;
      cur += ch;
      i++;
    }
  }
  if (started) out.push(cur);
  return out;
}
