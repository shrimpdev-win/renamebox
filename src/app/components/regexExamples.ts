import type { RenameRule } from '../../lib/types';

export interface RegexExample {
  title: string;
  find: string;
  replacement: string;
  before: string;
  after: string;
}

export const regexExamples: RegexExample[] = [
  {
    title: '날짜의 하이픈 지우기', find: '(\\d{4})-(\\d{2})-(\\d{2})', replacement: '$1$2$3',
    before: '2026-12-04_회의록.pdf', after: '20261204_회의록.pdf',
  },
  {
    title: '날짜를 연·월·일 순서로 바꾸기', find: '(\\d{2})-(\\d{2})-(\\d{4})', replacement: '$3-$1-$2',
    before: '12-04-2026_청구서.pdf', after: '2026-12-04_청구서.pdf',
  },
  {
    title: '밑줄 앞뒤의 단어 바꾸기', find: '^([^_]+)_(.+)$', replacement: '$2_$1',
    before: '홍길동_마케팅.xlsx', after: '마케팅_홍길동.xlsx',
  },
  {
    title: '대괄호 태그 지우기', find: '\\s+\\[[^\\]]*\\]$|\\[[^\\]]*\\]\\s*', replacement: '',
    before: '[최종] 기획안 [수정].pptx', after: '기획안.pptx',
  },
  {
    title: '앞쪽 번호와 기호 지우기', find: '^\\d+[._\\-\\s]+', replacement: '',
    before: '01. 프로젝트 개요.docx', after: '프로젝트 개요.docx',
  },
  {
    title: '숫자만 추출해 접두어 붙이기', find: '.*?(\\d+).*', replacement: 'EP_$1',
    before: 'DSC_0042_edit.mp4', after: 'EP_0042.mp4',
  },
  {
    title: '버전 꼬리표 통일', find: '_(v\\d+|진짜최종|최종)$', replacement: '_v03',
    before: '제안서_진짜최종.pdf', after: '제안서_v03.pdf',
  },
  {
    title: '연속 공백과 하이픈을 밑줄 하나로 바꾸기', find: '[\\s\\-]+', replacement: '_',
    before: '2026  가을 - 워크숍.jpg', after: '2026_가을_워크숍.jpg',
  },
  {
    title: '한글·영문·숫자 외의 기호 지우기', find: '[^가-힣a-zA-Z0-9_\\-\\s]', replacement: '',
    before: '회의록★(1)#중요!.docx', after: '회의록1중요.docx',
  },
  {
    title: '영문 카멜케이스 띄어쓰기', find: '([a-z])([A-Z])', replacement: '$1 $2',
    before: 'HeroBannerMain.png', after: 'Hero Banner Main.png',
  },
];

export function applyRegexExample(example: RegexExample, id: string): Extract<RenameRule, { type: 'replace' }> {
  return {
    id, type: 'replace', find: example.find, replacement: example.replacement,
    enabled: true, regex: true, caseSensitive: true, match: 'all',
  };
}
