import { Fragment, type ReactNode } from 'react';

// A small, safe subset of Markdown for text written by agents and people: paragraphs,
// headings, bullet and numbered lists, **bold**, `code`, [links](https://…).
// Everything is built as React nodes, so text can never become markup.

const INLINE = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;

function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[2] !== undefined) nodes.push(<strong key={match.index}>{match[2]}</strong>);
    else if (match[3] !== undefined) {
      nodes.push(
        <code key={match.index} className="rounded bg-sunken px-1 py-0.5 font-mono text-[0.88em]">
          {match[3]}
        </code>,
      );
    } else {
      nodes.push(
        <a key={match.index} href={match[5]} target="_blank" rel="noopener noreferrer" className="font-medium text-accent hover:underline">
          {match[4]}
        </a>,
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;

export function Markdown({ text }: { text: string }) {
  const blocks = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\s+$/g, ''))
    .filter(Boolean);
  if (blocks.length === 0) return null;

  return (
    <div className="space-y-2.5 leading-relaxed">
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        const heading = lines.length === 1 ? HEADING.exec(block) : null;
        if (heading) {
          return (
            <h3 key={i} className="text-[15px] font-semibold">
              {inline(heading[1]!)}
            </h3>
          );
        }
        for (const [pattern, List, style] of [
          [BULLET, 'ul', 'list-disc'],
          [NUMBERED, 'ol', 'list-decimal'],
        ] as const) {
          if (lines.every((line) => pattern.test(line))) {
            return (
              <List key={i} className={`${style} space-y-1 pl-5`}>
                {lines.map((line, j) => (
                  <li key={j}>{inline(pattern.exec(line)![1]!)}</li>
                ))}
              </List>
            );
          }
        }
        return (
          <p key={i}>
            {lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
