import { Tokenizer, type TokenizerCallbacks } from 'htmlparser2';

export interface HtmlHandler {
  /** One start tag. The names of the tag and of the attributes are in lower case. */
  open(name: string, attrs: ReadonlyMap<string, string>, selfClosing: boolean): void;
  close(name: string): void;
  /** One piece of text. The text of one element can come in more than one piece. */
  text(text: string): void;
}

const REPLACEMENT = '�';
const MAX_CODE_POINT = 0x10ffff;

function fromCodePoint(codePoint: number): string {
  return codePoint >= 0 && codePoint <= MAX_CODE_POINT ? String.fromCodePoint(codePoint) : REPLACEMENT;
}

const ignore = (): void => undefined;

/**
 * Reads the tags and the text of an HTML document in one pass.
 *
 * The tokenizer keeps no stack of open elements and makes no tree. Thus the time is linear in the length
 * of the document for each input, also for a page with a million tags that do not close.
 */
export function scanHtml(html: string, handler: HtmlHandler): void {
  let name = '';
  let attrs = new Map<string, string>();
  let attrName = '';
  let attrValue = '';

  const endTag = (selfClosing: boolean): void => {
    if (name !== '') handler.open(name, attrs, selfClosing);
    name = '';
  };

  const callbacks: TokenizerCallbacks = {
    onopentagname(start, end) {
      name = html.slice(start, end).toLowerCase();
      attrs = new Map();
    },
    onattribname(start, end) {
      attrName = html.slice(start, end).toLowerCase();
      attrValue = '';
    },
    onattribdata(start, end) {
      attrValue += html.slice(start, end);
    },
    onattribentity(codePoint) {
      attrValue += fromCodePoint(codePoint);
    },
    onattribend() {
      // The first value of an attribute counts, as in a browser.
      if (name !== '' && !attrs.has(attrName)) attrs.set(attrName, attrValue);
      attrValue = '';
    },
    onopentagend() {
      endTag(false);
    },
    onselfclosingtag() {
      endTag(true);
    },
    onclosetag(start, end) {
      handler.close(html.slice(start, end).toLowerCase());
    },
    ontext(start, end) {
      handler.text(html.slice(start, end));
    },
    ontextentity(codePoint) {
      handler.text(fromCodePoint(codePoint));
    },
    oncdata: ignore,
    oncomment: ignore,
    ondeclaration: ignore,
    onprocessinginstruction: ignore,
    onend: ignore,
  };

  const tokenizer = new Tokenizer({ decodeEntities: true }, callbacks);
  tokenizer.write(html);
  tokenizer.end();
}
