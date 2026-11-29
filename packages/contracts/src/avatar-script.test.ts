import { describe, expect, it } from 'vitest';
import { parseAvatarScript, stripAvatarScriptTags } from './index.js';

describe('avatar scripts', () => {
  it('keeps text order, groups blocking actions, and anchors inline expressions in plain text', () => {
    expect(parseAvatarScript('【挥手，点头】你好<开心>！＜眨眼＞')).toEqual({
      beats: [
        { kind: 'action', actions: ['wave', 'nod'] },
        { kind: 'text', text: '你好' },
        { kind: 'expression', expression: 'happy', offset: 2 },
        { kind: 'text', text: '！' },
        { kind: 'expression', expression: 'wink', offset: 3 },
      ],
      plainText: '你好！',
      dropped: [],
    });
  });

  it('resolves custom labels and preserves entire groups with unknown labels', () => {
    const vocab = { actions: { weave: ['摆尾'] }, expressions: { happy: ['你好呀'] } };
    const prose = '甲【摆尾,未知】乙';
    const text = `【摆尾】${prose}<你好呀>＜未知表情＞丙`;
    const result = parseAvatarScript(text, vocab);
    expect(result).toMatchObject({
      plainText: `${prose}＜未知表情＞丙`,
      dropped: ['未知', '未知表情'],
      beats: [
        { kind: 'action', actions: ['weave'] },
        { kind: 'text', text: prose },
        { kind: 'expression', expression: 'happy', offset: prose.length },
        { kind: 'text', text: '＜未知表情＞丙' },
      ],
    });
    expect(stripAvatarScriptTags(text, vocab)).toBe(result.plainText);
  });

  it('leaves long tags, line breaks, code and comparisons readable', () => {
    const text =
      '<' +
      '长'.repeat(33) +
      '> 【挥手\n点头】 <开心\n眨眼> x < y > z List<T>' +
      '\n\x60<div>【挥手】\x60\n\x60\x60\x60js\n<开心>\n\x60\x60\x60';
    expect(parseAvatarScript(text)).toEqual({
      beats: [{ kind: 'text', text }],
      plainText: text,
      dropped: [],
    });
  });

  it('preserves prose brackets, unknown angle tags and type arguments verbatim', () => {
    const text =
      '【注意】Check Promise<happy> and <section>. Array＜sad＞ Map<string,happy> <未知>';
    expect(parseAvatarScript(text)).toEqual({
      beats: [{ kind: 'text', text }],
      plainText: text,
      dropped: ['注意', 'section', '未知'],
    });
    expect(parseAvatarScript('')).toEqual({ beats: [], plainText: '', dropped: [] });
  });

  it('protects inline code and closed or unclosed fences while parsing adjacent dialogue', () => {
    const code = [
      'Use `` `【挥手】<happy>` ``.\r\n',
      '~~~md\r\n【挥手】<开心>\r\n~~~~\r\n',
      '````js\n```\n【点头】<happy>\n````\n',
    ].join('');
    const tail = '\n~~~\n【点头】<happy>';
    expect(parseAvatarScript(`${code}【挥手、点头】你好<开心>${tail}`)).toEqual({
      beats: [
        { kind: 'text', text: code },
        { kind: 'action', actions: ['wave', 'nod'] },
        { kind: 'text', text: '你好' },
        { kind: 'expression', expression: 'happy', offset: code.length + 2 },
        { kind: 'text', text: tail },
      ],
      plainText: `${code}你好${tail}`,
      dropped: [],
    });
  });

  it('preserves quoted fences verbatim and resumes parsing outside their quote level', () => {
    const code = [
      '> ~~~\n> 【挥手】<happy>\n> ~~~',
      '> ```\n> 【跳跃】<开心>\n> ```',
      '> >   ````js\n> > ```\n> > > ````\n> > 【点头】<开心>\n> > `````',
      '> > ~~~\n> > 【挥手】<开心>',
    ].join('\n');
    const result = parseAvatarScript(`【挥手】前奏<开心>\n${code}\n> 【点头】正文<开心>`);
    expect(result.plainText).toBe(`前奏\n${code}\n> 正文`);
    expect(result.beats.filter(({ kind }) => kind === 'action')).toEqual([
      { kind: 'action', actions: ['wave'] },
      { kind: 'action', actions: ['nod'] },
    ]);
    expect(result.dropped).toEqual([]);
  });

  it.each([
    '> - ~~~\n>   【挥手】<happy>\n>   ~~~',
    '1. ```\n   【跳跃】<开心>\n   ```',
    '- > 1) + ~~~\n  >      【挥手】<开心>\n  >      ~~~',
    '> * ~~~\n>   【挥手】<开心>\n> * ~~~',
  ])('preserves code in list and quote containers verbatim', (code) => {
    const result = parseAvatarScript(`${code}\n【打招呼】你好<委屈>`);
    expect(result).toEqual({
      beats: [
        { kind: 'text', text: `${code}\n` },
        { kind: 'action', actions: ['wave'] },
        { kind: 'text', text: '你好' },
        { kind: 'expression', expression: 'sad', offset: code.length + 3 },
      ],
      plainText: `${code}\n你好`,
      dropped: [],
    });
  });

  it('ends an unclosed list fence when prose resumes in a sibling item', () => {
    const code = '> - ~~~\n>   【挥手】<happy>';
    expect(stripAvatarScriptTags(`${code}\n> - 【点头】正文<开心>`)).toBe(`${code}\n> - 正文`);
  });

  it('starts a new fence when a sibling list item opens its own fence', () => {
    const code = '> - ~~~\n>   【挥手】<happy>\n> - ~~~\n>   【点头】<happy>\n>   ~~~';
    expect(parseAvatarScript(code)).toEqual({
      beats: [{ kind: 'text', text: code }],
      plainText: code,
      dropped: [],
    });
  });
});
