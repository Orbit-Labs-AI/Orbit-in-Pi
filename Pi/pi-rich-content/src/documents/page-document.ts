export interface PageDocument {
  readonly html: string;
  /** Otherwise the rules for artifacts apply, plus any stricter policy in the document itself. */
  readonly policy?: string;
  /** Only web pages have neighboring files. Media and document readers use the original file. */
  readonly assets?: "beside" | "media" | "reader";
}
