import assert from 'node:assert/strict';
import { isValidElement, createElement, type ReactElement } from 'react';
import {
  __i18nLocale, __i18nNode, __i18nPattern, __i18nText, __i18nValue, activateLanguage, activeLanguage, availableLanguages, languageVersion,
  onLanguageChange, registerLanguages, registerMessages, resolveLanguage, textMatches,
} from '../src/renderer/lib/i18n-runtime';

const ok = (name: string) => console.log(`ok   ${name}`);

async function main() {
  assert.equal(__i18nText('Open {0}', 'a'), 'Open a');
  assert.equal(__i18nText('Block##cursor'), 'Block');
  assert.equal(__i18nNode('{0} of {1}', 1, null), '1 of ');
  assert.equal(__i18nPattern('Open a'), 'Open a');
  assert.equal(__i18nLocale('en-US'), 'en-US');
  assert.equal(__i18nLocale(), undefined);
  ok('English is the source text, with its places filled');

  registerLanguages([{ code: 'zh-CN', name: '简体中文', english: 'Chinese (Simplified)' }]);
  assert.deepEqual(availableLanguages().map((l) => l.code), ['en', 'zh-CN']);
  assert.equal(resolveLanguage('zh-CN'), 'zh-CN');
  assert.equal(resolveLanguage('en'), 'en');
  assert.equal(resolveLanguage('xx'), 'zh-CN');
  assert.equal(resolveLanguage(undefined), 'zh-CN');
  ok('only a known language is chosen, and Chinese without a choice');

  let heard = 0;
  const stop = onLanguageChange(() => { heard += 1; });
  await registerMessages(async (code) => (code === 'zh-CN' ? {
    'Open {0}': '打开 {0}', Block: '阻止', 'Block##cursor': '方块', Files: '文件', '{0} file{1}': '{0} 个文件', 'permission denied': '没有权限',
    'Could not save {0}: {1}': '无法保存 {0}：{1}', '{0}m ago': '{0} 分钟前', '{0} of {1} {2}': '{1} 中的 {0} {2}', Idle: '空闲', 'Run {0}': '运行 {0}',
  } : undefined));
  assert.equal(await activateLanguage('zh-CN'), true);
  assert.equal(activeLanguage(), 'zh-CN');
  assert.equal(heard, 1);
  const version = languageVersion();
  assert.equal(await activateLanguage('zh-CN'), true);
  assert.equal(languageVersion(), version);
  ok('a change is announced once and the same language is not a change');

  assert.equal(__i18nText('Open {0}', 'x'), '打开 x');
  assert.equal(__i18nText('Not translated {0}', 'x'), 'Not translated x');
  assert.equal(__i18nText('Block##cursor'), '方块');
  assert.equal(__i18nText('Block##other'), '阻止');
  assert.equal(__i18nText('Files##here'), '文件');
  ok('a context has its own word, or the plain one');

  assert.equal(__i18nValue('Files'), '文件');
  assert.equal(__i18nValue('My Files'), 'My Files');
  assert.equal(__i18nValue(4), 4);
  ok('a value is translated only when it is exactly a known text');

  assert.equal(__i18nPattern('Could not save C:/a.txt: permission denied'), '无法保存 C:/a.txt：没有权限');
  assert.equal(__i18nPattern('3 files'), '3 个文件');
  assert.equal(__i18nPattern('1 file'), '1 个文件');
  assert.equal(__i18nPattern('5m ago'), '5 分钟前');
  assert.equal(__i18nPattern('Idle · 5m ago'), '空闲 · 5 分钟前');
  assert.equal(__i18nPattern('Run the tests'), 'Run the tests');
  assert.equal(__i18nPattern('idle'), '空闲');
  assert.equal(__i18nPattern('x'.repeat(5000)), 'x'.repeat(5000));
  ok('a composed message is recognised, a person\'s sentence is not');

  const node = __i18nNode('{0} of {1} {2}', createElement('b', null, 1), 2, 'x') as ReactElement<{ children: unknown[] }>;
  assert.ok(isValidElement(node));
  assert.deepEqual(node.props.children.map((c) => (isValidElement(c) ? 'el' : c)), [2, ' 中的 ', 'el', ' ', 'x']);
  assert.equal(__i18nNode('{0} of {1} {2}', 1, 2, undefined), '2 中的 1 ');
  ok('an element moves to its place in the sentence');

  assert.equal(__i18nText('Open {0}', '{0}'), '打开 {0}');
  assert.equal(textMatches('Files', '文'), true);
  assert.equal(textMatches('Files', 'fil'), true);
  assert.equal(textMatches('Files', 'zzz'), false);
  assert.equal(__i18nLocale('en-US'), 'zh-CN');
  ok('search finds both languages');

  await registerMessages(async (code) => (code === 'zh-CN' ? { Later: '稍后' } : undefined));
  assert.equal(__i18nText('Later'), '稍后');
  assert.equal(__i18nText('Open {0}', 'x'), '打开 x');
  ok('the workspace adds its messages to the ones already there');

  await activateLanguage('nothing');
  assert.equal(activeLanguage(), 'en');
  assert.equal(__i18nText('Later'), 'Later');
  stop();
  ok('an unknown language is English');
}

void main().catch((error) => { console.error(error); process.exit(1); });
