import { finalAnnouncement, nextAnnouncement, readable } from "./announce";

const streaming = { locale: "en-US", settled: false };

describe("What a screen reader is told about a streaming reply", () => {
  it("waits for a whole sentence, and says nothing for half of one", () => {
    expect(nextAnnouncement("This is the start of a sen", 0, streaming)).toEqual({
      say: "",
      spoken: 0,
    });
  });

  it("says the complete sentences, and keeps the half sentence for later", () => {
    const text = "First sentence. Second one! And a third that is not fini";

    const first = nextAnnouncement(text, 0, streaming);

    expect(first.say).toBe("First sentence. Second one!");
    const later = nextAnnouncement(`${text}shed. Next`, first.spoken, streaming);
    expect(later.say).toBe("And a third that is not finished.");
  });

  it("never repeats what was already said", () => {
    const text = "One. Two. Three";
    const first = nextAnnouncement(text, 0, streaming);

    expect(nextAnnouncement(text, first.spoken, streaming)).toEqual({
      say: "",
      spoken: first.spoken,
    });
  });

  it("reads a paragraph break as the end of a thought", () => {
    expect(nextAnnouncement("A heading without a stop\n\nThen text", 0, streaming).say).toBe(
      "A heading without a stop",
    );
  });

  it("does not read a code block that is still open, and reads the words before it", () => {
    const text = "Here is the code.\n\n```ts\nconst answer = 4";

    expect(nextAnnouncement(text, 0, streaming).say).toBe("Here is the code.");
  });

  it("does not read the marks of Markdown or the address of a link", () => {
    const text = "## A **bold** move with [a link](https://example.com/secret) and `code`.\n\n";

    expect(nextAnnouncement(text, 0, streaming).say).toBe("A bold move with a link and code.");
  });

  it("says what remains when the reply is over, even without a last full stop", () => {
    const text = "One. Two and a half";
    const first = nextAnnouncement(text, 0, streaming);

    expect(finalAnnouncement(text, first.spoken)).toBe("Two and a half");
    expect(finalAnnouncement("One.", nextAnnouncement("One.\n\n", 0, streaming).spoken)).toBe("");
  });

  it("reads list items and quotes as plain words", () => {
    expect(readable("- one\n- two\n\n> quoted")).toBe("one two quoted");
  });
});

describe("Words a reply streams, as they are said (F-164)", () => {
  it("keeps the names in code as they are written", () => {
    const text = "Rename `__init__` to `snake_case_name` in `file_name.ts` now. Then";

    expect(nextAnnouncement(text, 0, streaming).say).toBe(
      "Rename __init__ to snake_case_name in file_name.ts now.",
    );
  });

  it("keeps a word with underscores in it whole", () => {
    expect(readable("Set max_retries and the *real* value.")).toBe(
      "Set max_retries and the real value.",
    );
  });

  it("does not end a sentence at a dot inside a name or a number", () => {
    const text = "Open main.rs and set it to 3.14 for now. Next";

    expect(nextAnnouncement(text, 0, streaming).say).toBe(
      "Open main.rs and set it to 3.14 for now.",
    );
  });

  it.each([
    ["ja", "最初の文です。二番目の文です。三番目", "最初の文です。二番目の文です。"],
    ["zh", "第一句话。第二句话！第三", "第一句话。第二句话！"],
    ["hi", "पहला वाक्य है। दूसरा", "पहला वाक्य है।"],
    ["ar", "هل هذا صحيح؟ نعم", "هل هذا صحيح؟"],
  ])("ends a sentence where %s ends one", (locale, text, said) => {
    expect(nextAnnouncement(text, 0, { locale, settled: false }).say).toBe(said);
  });

  it("holds the last sentence until something follows it, as it may go on", () => {
    // "Version 3." may be the start of "Version 3.14 is out."
    expect(nextAnnouncement("It is version 3.", 0, streaming).say).toBe("");
    expect(nextAnnouncement("It is version 3.14 is out. More", 0, streaming).say).toBe(
      "It is version 3.14 is out.",
    );
  });

  it("says the last sentence once the reply moved on to something else, such as a tool", () => {
    expect(
      nextAnnouncement("Let me read the file.", 0, { locale: "en-US", settled: true }),
    ).toEqual({ say: "Let me read the file.", spoken: "Let me read the file.".length });
  });

  it("does not say a mark that is still open, and keeps its place once it closes", () => {
    const first = nextAnnouncement("Start. **Bold words. More", 0, streaming);
    expect(first.say).toBe("Start. Bold words.");
    const next = nextAnnouncement("Start. **Bold words.** More. And", first.spoken, streaming);
    expect(next.say).toBe("More.");
  });
});
