import { msg } from "gt-react";

const design = msg({ context: "one-word team name" })`Design`;
const engineering = msg({ context: "one-word team name" })`Engineering`;
const testing = msg({ context: "one-word team name" })`Testing`;
const standby = [design, engineering, testing];

const specialties = [
  {
    label: testing,
    pattern:
      /\b(?:tests?|testing|testers?|qa|verify|validation|review|audit|checks?|quality|pruebas|testes|prüfen)\b|テスト|测试|테스트|тест/iu,
  },
  {
    label: msg({ context: "one-word team name" })`Marketing`,
    pattern:
      /\b(?:marketing|ads?|advertising|campaigns?|seo|promotion|outreach|growth|branding|social media|publicidad|campagne|werbung)\b|营销|マーケティング|마케팅|маркетинг/iu,
  },
  {
    label: design,
    pattern:
      /\b(?:design(?:ers?|ing)?|redesign|ui|ux|art|visuals?|layout|styles?|css|icons?|animation|diseño|conception|gestaltung)\b|デザイン|设计|디자인|дизайн/iu,
  },
  {
    label: msg({ context: "one-word team name" })`Research`,
    pattern:
      /\b(?:research(?:ers?)?|investigate|explore|compare|find|sources?|recherche|investigación|pesquisa)\b|調査|研究|조사|исследован/iu,
  },
  {
    label: msg({ context: "one-word team name" })`Writing`,
    pattern:
      /\b(?:writing|writers?|copywriting|copy|content|docs?|documentation|readme|articles?|blog|editorial|redacción|rédaction)\b|文案|執筆|문서|текст/iu,
  },
  {
    label: msg({ context: "one-word team name" })`Data`,
    pattern:
      /\b(?:data|dataset|analytics|analysis|analyze|metrics|csv|charts?|datos|données|daten|dados)\b|データ|数据|데이터|данны/iu,
  },
  {
    label: msg({ context: "one-word team name" })`Planning`,
    pattern:
      /\b(?:plan(?:ning)?|roadmap|strategy|scope|outline|architecture|planificación|planung)\b|計画|规划|기획|план/iu,
  },
];

// The first specialty usually describes the job, as in “Test the marketing page”.
export function teamName(title: string | undefined, index: number) {
  if (!title?.trim()) return standby[index % standby.length] ?? engineering;
  let label = engineering;
  let first = Infinity;
  for (const specialty of specialties) {
    const position = title.search(specialty.pattern);
    if (position >= 0 && position < first) {
      first = position;
      label = specialty.label;
    }
  }
  return label;
}
