import { describe, expect, it } from 'vitest';
import { tokenizeArgs } from '../src/ffmpeg/args.js';

describe('tokenizeArgs', () => {
  it('splits on whitespace', () => {
    expect(tokenizeArgs('-x265-params aq-mode=3 -tune grain')).toEqual([
      '-x265-params', 'aq-mode=3', '-tune', 'grain',
    ]);
  });

  it('handles empty input', () => {
    expect(tokenizeArgs('')).toEqual([]);
    expect(tokenizeArgs('   ')).toEqual([]);
  });

  it('groups double-quoted strings', () => {
    expect(tokenizeArgs('-x265-params "aq-mode=3:psy-rd=2.0"')).toEqual([
      '-x265-params', 'aq-mode=3:psy-rd=2.0',
    ]);
  });

  it('groups single-quoted strings', () => {
    expect(tokenizeArgs("-svtav1-params 'film-grain=8:tune=0'")).toEqual([
      '-svtav1-params', 'film-grain=8:tune=0',
    ]);
  });

  it('supports escaped quotes inside double quotes', () => {
    expect(tokenizeArgs('-metadata title="my \\"clip\\""')).toEqual([
      '-metadata', 'title=my "clip"',
    ]);
  });

  it('supports backslash escapes outside quotes', () => {
    expect(tokenizeArgs('a\\ b c')).toEqual(['a b', 'c']);
  });

  it('handles quotes adjacent to text', () => {
    expect(tokenizeArgs('foo="bar baz"')).toEqual(['foo=bar baz']);
  });

  it('preserves empty quoted strings', () => {
    expect(tokenizeArgs('-vf ""')).toEqual(['-vf', '']);
  });

  it('throws on unterminated quotes', () => {
    expect(() => tokenizeArgs('-x265-params "oops')).toThrow(/unterminated/);
    expect(() => tokenizeArgs("-p 'oops")).toThrow(/unterminated/);
  });

  it('throws on trailing backslash', () => {
    expect(() => tokenizeArgs('foo\\')).toThrow(/trailing/);
  });
});
