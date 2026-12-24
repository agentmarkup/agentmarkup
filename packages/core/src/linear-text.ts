// String scans that replace regexes whose cost was superlinear on hostile input.

/** `value.replace(/[chars]+$/, '')`, without retrying the run from each of its characters. */
export function trimEndChars(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1])) {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * The value of a trimmed `field: value` record whose field and colon match `prefix`, or
 * null when it does not match: what `/^field\s*:\s*(.*)$/i` captures. A value that holds a
 * line terminator `.` does not match (CR, LF, U+2028, U+2029) is no value, as there; the
 * regex found that out once per character of the blanks before it.
 */
export function fieldValue(record: string, prefix: RegExp): string | null {
  const match = prefix.exec(record);
  if (!match) {
    return null;
  }
  const value = record.slice(match[0].length).trimStart();
  return /[\n\r\u2028\u2029]/.test(value) ? null : value;
}
