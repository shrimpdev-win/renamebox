import { t } from '../../lib/i18n';
import { Button, Dialog } from '../../ui';
import { regexExamples, type RegexExample } from './regexExamples';

const symbols = [
  ['\\d', '숫자 한 글자'],
  ['\\s', '공백 한 글자'],
  ['.', '줄바꿈을 제외한 한 글자'],
  ['+', '앞의 항목을 한 번 이상 반복'],
  ['*', '앞의 항목을 0번 이상 반복'],
  ['^ · $', '이름의 처음과 끝'],
  ['(…) → $1, $2', '괄호로 묶은 내용을 치환할 때 순서대로 사용'],
  ['$$', '달러 기호 한 개를 그대로 입력'],
];

interface Props {
  onClose: () => void;
  onApply: (example: RegexExample) => void;
  busy: boolean;
  atLimit: boolean;
}

export function RegexGuideDialog({ onClose, onApply, busy, atLimit }: Props) {
  return (
    <Dialog open title={t('정규식 예시·가이드')} onClose={onClose} closeLabel={t('닫기')} width={690}>
      <p className="app-regex-intro">
        {t('확장자를 제외한 파일 이름에 적용합니다.')}
        {atLimit && <> {t('규칙을 더하려면 기존 규칙을 하나 지워 주세요.')}</>}
      </p>
      <ol className="app-regex-examples">
        {regexExamples.map((item) => (
          <li key={item.title} className="app-regex-example">
            <div className="app-regex-heading">
              <h3>{t(item.title)}</h3>
              <Button size="sm" disabled={busy || atLimit} onClick={() => onApply(item)}>{t('바로 적용')}</Button>
            </div>
            <dl className="app-regex-fields">
              <dt>{t('찾을 말')}</dt><dd><code>{item.find}</code></dd>
              <dt>{t('바꿀 말')}</dt><dd>{item.replacement ? <code>{item.replacement}</code> : t('지움')}</dd>
            </dl>
            <p className="app-regex-result"><samp>{item.before}</samp> → <samp>{item.after}</samp></p>
          </li>
        ))}
      </ol>
      <table className="app-regex-symbols">
        <caption>{t('자주 쓰는 정규식 기호')}</caption>
        <tbody>
          {symbols.map(([token, meaning]) => (
            <tr key={token}><th scope="row"><code>{token}</code></th><td>{t(meaning)}</td></tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
