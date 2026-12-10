import type { FileItem, Preset, RenameRule } from '../../lib/types';

type WithoutIdentity<T> = T extends unknown ? Omit<T, 'id' | 'enabled'> : never;
type RuleInput = WithoutIdentity<RenameRule>;

function numbering(position: 'prefix' | 'suffix' | 'replace', width: number, separator = '_'): RuleInput {
  return { type: 'sequence', start: 1, step: 1, width, position, separator };
}

export function builtInPresets(): Preset[] {
  const entries: [string, RuleInput[]][] = [
    [
      '제출서류 날짜+순번',
      [
        { type: 'date', source: 'today', format: 'YYYY-MM-DD', side: 'prefix', separator: '_' },
        numbering('suffix', 2),
      ],
    ],
    [
      '사진 날짜+순번',
      [
        numbering('replace', 3),
        { type: 'date', source: 'exif', format: 'YYYYMMDD', side: 'prefix', separator: '_' },
      ],
    ],
    [
      '유튜브 클립 정리',
      [
        numbering('replace', 3),
        { type: 'insert', position: 'front', index: 0, text: '인터뷰_' },
        {
          type: 'fixedDate',
          date: '2026-12-03',
          confirmOnPresetLoad: true,
          format: 'YYYYMMDD',
          side: 'prefix',
          separator: '_',
        },
      ],
    ],
    [
      '보고서 버전 정리',
      [
        {
          type: 'replace',
          find: '_(v[0-9]+|진짜최종|최종)$',
          replacement: '_v03',
          regex: true,
          caseSensitive: false,
          match: 'first',
        },
      ],
    ],
    [
      '공백→밑줄+소문자',
      [
        { type: 'whitespace', trimEdges: true, replacement: '_' },
        { type: 'letterCase', style: 'lower' },
        { type: 'extension', action: 'lower' },
      ],
    ],
    [
      '수정일 보관',
      [{ type: 'date', source: 'modified', format: 'YYYY-MM-DD', side: 'suffix', separator: '_' }],
    ],
    ['발표 슬라이드 순번', [numbering('prefix', 2, '-')]],
    [
      '괄호 메모 지우기',
      [{ type: 'removeParentheses' }, { type: 'whitespace', trimEdges: true, replacement: ' ' }],
    ],
    ['확장자 소문자 통일', [{ type: 'extension', action: 'lower' }]],
  ];
  return entries.map(([name, rules], i) => {
    const id = 'P' + String(i + 1).padStart(2, '0');
    return {
      id,
      name,
      builtIn: true,
      sort: { by: 'name', direction: 'asc' },
      rules: rules.map((rule, j) => ({ ...rule, id: id + '-' + (j + 1), enabled: true })),
    };
  });
}

export function sampleFiles(): FileItem[] {
  const groups = [
    {
      folder: '문서',
      id: 'documents',
      names: ['영수증.pdf', '표지_최종.PSD', '표지_진짜최종.PSD', '계약서 (검토용).pdf'],
    },
    {
      folder: '사진',
      id: 'photos',
      names: ['IMG_4821.JPG', 'IMG_4822.HEIC', '부산 출장 현장.JPG', '영수증 택시.png'],
    },
    {
      folder: '영상',
      id: 'clips',
      names: ['DSC00124.MP4', 'Hero  Banner.PNG', '결론.png', '인터뷰 B롤.MOV'],
    },
  ];
  return groups.flatMap((group, index) =>
    group.names.map((name, n): FileItem => {
      const photo = group.id === 'photos' && n < 3;
      const date = new Date(2026, 11, 3, 12, n).getTime();
      return {
        id: 'sample-' + (index * 4 + n + 1),
        name,
        folderIds: ['sample-' + group.id],
        displayParent: 'C:\\체험\\' + group.folder,
        storage: 'ntfs',
        sizeBytes: String((index === 2 ? 86530 : 2154) * (n + 1) * 1024),
        modifiedAtMs: date,
        createdAtMs: date - 3600000,
        exifDate: photo ? '2026-12-03' : null,
        exifState: photo ? 'found' : 'missing',
      };
    }),
  );
}
