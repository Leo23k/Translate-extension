var KokoroFE = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // entry.ts
  var entry_exports = {};
  __export(entry_exports, {
    SeaDictionary: () => SeaDictionary,
    phonemizeChunks: () => phonemizeChunks
  });

  // D:/Data/HuggingFace/models/Kokoro-Vietnamese-Lite/frontend/normalize-text.ts
  var MAX_TEXT_CHARACTERS = 1e4;
  var DIGITS = ["kh\xF4ng", "m\u1ED9t", "hai", "ba", "b\u1ED1n", "n\u0103m", "s\xE1u", "b\u1EA3y", "t\xE1m", "ch\xEDn"];
  var LATIN_LETTER_NAMES = [
    "a",
    "b\xEA",
    "x\xEA",
    "d\xEA",
    "e",
    "\xE9p",
    "gi\xEA",
    "h\xE1t",
    "i",
    "gi\xE2y",
    "ca",
    "e l\u1EDD",
    "em m\u1EDD",
    "en n\u1EDD",
    "o",
    "p\xEA",
    "quy",
    "e r\u1EDD",
    "\xE9t",
    "t\xEA",
    "u",
    "v\xEA",
    "v\xEA k\xE9p",
    "\xEDch",
    "i d\xE0i",
    "d\xE9t"
  ];
  function spellUnsupportedLatinWords(text) {
    return text.replace(/[\p{L}\p{M}]+/gu, (word) => {
      if (!/^[a-z]+$/i.test(word) || !/[fjwz]/iu.test(word)) return word;
      return Array.from(
        word.toLowerCase(),
        (letter) => LATIN_LETTER_NAMES[letter.charCodeAt(0) - 97]
      ).join(" ");
    });
  }
  function digitSequence(value) {
    return Array.from(value, (digit) => DIGITS[Number(digit)] ?? "").join(" ");
  }
  function group(value, full) {
    const hundreds = Math.floor(value / 100);
    const tens = Math.floor(value % 100 / 10);
    const ones = value % 10;
    const words = [];
    if (hundreds > 0 || full) words.push(DIGITS[hundreds] ?? "", "tr\u0103m");
    if (tens > 1) words.push(DIGITS[tens] ?? "", "m\u01B0\u01A1i");
    else if (tens === 1) words.push("m\u01B0\u1EDDi");
    else if (ones > 0 && (hundreds > 0 || full)) words.push("l\u1EBB");
    if (ones > 0) {
      words.push(
        ones === 1 && tens > 1 ? "m\u1ED1t" : ones === 5 && tens > 0 ? "l\u0103m" : DIGITS[ones] ?? ""
      );
    }
    return words.join(" ");
  }
  function integer(value) {
    if (value.length > 9)
      throw new Error(
        "Speech numbers support at most nine digits. Write longer numbers or codes in words."
      );
    if (value.length > 1 && value.startsWith("0")) return digitSequence(value);
    let remaining = Number(value);
    if (remaining === 0) return DIGITS[0];
    const words = [];
    for (const [scale, name] of [
      [1e6, "tri\u1EC7u"],
      [1e3, "ngh\xECn"],
      [1, ""]
    ]) {
      const part = Math.floor(remaining / scale);
      remaining %= scale;
      if (part === 0) continue;
      words.push(group(part, words.length > 0 && part < 100));
      if (name !== "") words.push(name);
    }
    return words.join(" ");
  }
  function date(day, month, year) {
    const d = Number(day);
    const m = Number(month);
    const y = Number(year);
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (y < 1 || m < 1 || m > 12 || d < 1 || d > (days[m - 1] ?? 0))
      throw new Error(
        "Invalid speech date. Use a valid ISO date or an explicit ng\xE0y day/month/year."
      );
    return `ng\xE0y ${integer(String(d))} th\xE1ng ${integer(String(m))} n\u0103m ${integer(String(y))}`;
  }
  function normalizeVietnameseSpeech(text) {
    if (text.length > MAX_TEXT_CHARACTERS)
      throw new Error("Use at most 10000 characters before speech normalization.");
    let spoken = text.normalize("NFC");
    if (/[\p{L}][+#]|[+#][\p{L}]/u.test(spoken))
      throw new Error("Technical names containing symbols need an explicit spoken form.");
    spoken = spoken.replace(
      /(?<![\p{L}\p{N}])(?:ngày\s+)?(\d{4})-(\d{2})-(\d{2})(?![\p{L}\p{N}])/giu,
      (_match, year, month, day) => date(day, month, year)
    );
    spoken = spoken.replace(
      /(?<![\p{L}\p{N}])ngày\s+(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\p{L}\p{N}])/giu,
      (_match, day, month, year) => date(day, month, year)
    );
    spoken = spoken.replace(
      /(?<![\p{L}\p{N}:])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![\p{L}\p{N}:])/gu,
      (_match, hour, minute, second) => {
        if (Number(hour) > 23 || Number(minute) > 59 || second !== void 0 && Number(second) > 59)
          throw new Error("Speech times use a valid 24-hour HH:MM or HH:MM:SS value.");
        const result = `${integer(String(Number(hour)))} gi\u1EDD ${integer(String(Number(minute)))} ph\xFAt`;
        return second === void 0 ? result : `${result} ${integer(String(Number(second)))} gi\xE2y`;
      }
    );
    if (/\d\s*[:/]\s*\d/u.test(spoken))
      throw new Error(
        "Ambiguous date, ratio or fraction. Use an ISO date, explicit ng\xE0y day/month/year, or words."
      );
    spoken = spoken.replace(/(\d)\s+-\s+(?=\d)/gu, "$1 tr\u1EEB ");
    spoken = spoken.replace(/−(?=\d)/gu, "-");
    spoken = spoken.replace(/(\d)\+(?=\d)/gu, "$1 c\u1ED9ng ");
    spoken = spoken.replace(/(\d)\s*\*\s*(?=\d)/gu, "$1 nh\xE2n ");
    spoken = spoken.replace(
      /[+-]?\d+(?:[.,]\d+)?/gu,
      (value, offset, source) => {
        const before = source.slice(0, offset).at(-1) ?? "";
        const after = source.slice(offset + value.length, offset + value.length + 1);
        const previous = source.slice(0, offset - 1).at(-1) ?? "";
        const following = source.slice(offset + value.length + 1, offset + value.length + 2);
        if (/[\p{L}\p{N}:/-]/u.test(before) || /[\p{L}\p{N}:/-]/u.test(after) || /[.,]/u.test(before) && /[\p{L}\p{N}]/u.test(previous) || /[.,]/u.test(after) && /\d/u.test(following))
          throw new Error(
            "Ambiguous speech number or code. Write codes, ranges, fractions and grouping in words."
          );
        const sign = value.startsWith("-") ? "\xE2m " : value.startsWith("+") ? "d\u01B0\u01A1ng " : "";
        const unsigned = value.replace(/^[+-]/u, "");
        const [whole = "", fraction] = unsigned.split(/[.,]/u);
        if (fraction === void 0) return sign + integer(whole);
        if (fraction.length === 3)
          throw new Error("Ambiguous decimal or thousands separator. Write this number in words.");
        if (fraction.length > 6)
          throw new Error(
            "Speech decimals support at most six fractional digits. Write this number in words."
          );
        return `${sign}${integer(whole)} ph\u1EA9y ${digitSequence(fraction)}`;
      }
    );
    spoken = spoken.replace(/%/gu, " ph\u1EA7n tr\u0103m ").replace(/&/gu, " v\xE0 ").replace(/\+/gu, " c\u1ED9ng ").replace(/=/gu, " b\u1EB1ng ").replace(/×/gu, " nh\xE2n ").replace(/÷/gu, " chia ").replace(/℃|°\s*C(?![\p{L}\p{N}])/giu, " \u0111\u1ED9 x\xEA ").replace(/℉|°\s*F(?![\p{L}\p{N}])/giu, " \u0111\u1ED9 \xE9p ").replace(/°/gu, " \u0111\u1ED9 ");
    spoken = spellUnsupportedLatinWords(spoken).replace(/\s+/gu, " ").trim();
    if (spoken.length > MAX_TEXT_CHARACTERS)
      throw new Error(
        "Expanded speech exceeds 10000 characters. Split the source caption before dubbing."
      );
    return spoken;
  }

  // D:/Data/HuggingFace/models/Kokoro-Vietnamese-Lite/frontend/frontend.ts
  var SeaDictionary = class {
    constructor(bytes) {
      this.bytes = bytes;
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (bytes.length < 48 || new TextDecoder().decode(bytes.subarray(0, 4)) !== "SEAP" || this.u32(4) !== 2)
        throw new Error("A pinned SEAP v2 dictionary is required.");
      for (const [countAt, offsetAt, stride] of [
        [8, 20, 4],
        [12, 24, 8],
        [16, 28, 12]
      ]) {
        if (countAt === void 0 || offsetAt === void 0 || stride === void 0 || this.u32(offsetAt) + this.u32(countAt) * stride > bytes.length)
          throw new Error("Invalid SEAP index bounds.");
      }
    }
    bytes;
    view;
    decoder = new TextDecoder("utf-8", { fatal: true });
    u32(at) {
      return this.view.getUint32(at, true);
    }
    string(id) {
      if (id >= this.u32(8)) throw new Error("Invalid dictionary string ID.");
      const start = 48 + this.u32(this.u32(20) + id * 4);
      const end = this.bytes.indexOf(0, start);
      if (start < 48 || end < start || end - start > 4096)
        throw new Error("Invalid dictionary string.");
      return this.decoder.decode(this.bytes.subarray(start, end));
    }
    search(word, common) {
      const stride = common ? 12 : 8;
      const position = this.u32(common ? 28 : 24);
      let low = 0, high = this.u32(common ? 16 : 12) - 1;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2), at = position + mid * stride;
        const key = this.string(this.u32(at));
        if (key === word)
          return common ? [this.string(this.u32(at + 4)), this.string(this.u32(at + 8))] : [this.string(this.u32(at + 4))];
        if (key < word) low = mid + 1;
        else high = mid - 1;
      }
      return null;
    }
    lookup(word, preferEnglish = false) {
      const key = word.toLowerCase().normalize("NFC");
      const common = this.search(key, true);
      return common ? common[preferEnglish ? 1 : 0] ?? null : this.search(key, false)?.[0] ?? null;
    }
  };
  var LETTERS = {
    a: "e\u026A",
    b: "bi\u02D0",
    c: "si\u02D0",
    d: "di\u02D0",
    e: "i\u02D0",
    f: "\u025Bf",
    g: "\u02A4i\u02D0",
    h: "e\u026A\u02A7",
    i: "a\u026A",
    j: "\u02A4e\u026A",
    k: "ke\u026A",
    l: "\u025Bl",
    m: "\u025Bm",
    n: "\u025Bn",
    o: "o\u028A",
    p: "pi\u02D0",
    q: "kju\u02D0",
    r: "\u0251\u02D0\u0279",
    s: "\u025Bs",
    t: "ti\u02D0",
    u: "ju\u02D0",
    v: "vi\u02D0",
    w: "d\u028Cb\u0259lju\u02D0",
    x: "\u025Bks",
    y: "wa\u026A",
    z: "zi\u02D0"
  };
  var TONES = {
    "1": "\u2192",
    "7": "\u2192",
    "2": "\u2198",
    "3": "\u2197",
    \u025C: "\u2197",
    "4": "\u2193",
    "5": "\u0294\u2197",
    "6": "\u0294\u2193"
  };
  var PRONUNCIATIONS = Object.assign(
    /* @__PURE__ */ Object.create(null),
    {
      qwen: "<en>kw\u02C8\u025Bn",
      ollama: "<en>o\u028Al\u02C8\u0251\u02D0m\u0259",
      nemotron: "<en>n\u02C8\u025Bm\u0259t\u0279\u0251\u02D0n",
      supabase: "<en>s\u02C8u\u02D0p\u0259be\u026As",
      groq: "<en>\u0261\u0279\u02C8\u0251\u02D0k",
      langgraph: "<en>l\u02C8\xE6\u014B\u0261\u0279\xE6f",
      langfuse: "<en>l\u02C8\xE6\u014Bfju\u02D0z",
      runpod: "<en>\u0279\u02C8\u028Cnp\u0251\u02D0d",
      "dall-e": "<en>d\u02C8\u0251\u02D0li",
      chatgpt: "<en>\u02A7\u02C8\xE6t \u02A4\u02CCi\u02D0p\u02CCi\u02D0t\u02C8i\u02D0",
      // All-caps words said as words, not letters.
      ram: "<en>\u0279\u02C8\xE6m",
      sim: "<en>s\u02C8\u026Am",
      tech: "<en>t\u02C8\u025Bk"
    }
  );
  var SPELLED = /* @__PURE__ */ new Set(["aws", "ide", "otp", "adk", "adlc"]);
  var ACRONYM = /^[A-Z]{2,}$/u;
  var spell = (word) => {
    const letters = Array.from(word.toLowerCase(), (char) => LETTERS[char]);
    return letters.every(Boolean) ? letters.join(" ") : null;
  };
  function compoundReading(word, dictionary) {
    const english = (part) => {
      const reading = PRONUNCIATIONS[part.toLowerCase()] ?? dictionary.lookup(part, true);
      return reading?.startsWith("<en>") ? adapt(reading, part) : null;
    };
    const parts = word.split(new RegExp("-|(?<=\\p{Ll})(?=\\p{Lu})|(?<=\\p{Lu})(?=\\p{Lu}\\p{Ll})", "u")).filter(Boolean);
    const untagged = (part) => {
      const reading = /^[a-z]+$/iu.test(part) ? dictionary.lookup(part, true) : null;
      return reading ? adapt(reading.startsWith("<en>") ? reading : `<en>${reading}`, part) : null;
    };
    if (parts.length > 1) {
      const readings = parts.map(
        (part) => ACRONYM.test(part) ? spell(part) : english(part) ?? joined(part) ?? untagged(part)
      );
      return readings.every((reading) => reading !== null) ? readings.join(" ") : null;
    }
    return joined(word);
    function joined(part) {
      const text = part.toLowerCase();
      if (!/^[a-z]{6,24}$/u.test(text)) return null;
      const best = [[]];
      for (let end = 3; end <= text.length; end++) {
        best[end] = null;
        for (let start = 0; start <= end - 3; start++) {
          const before = best[start];
          if (before === null || before === void 0) continue;
          if (best[end] !== null && best[end].length <= before.length + 1) continue;
          const reading = english(text.slice(start, end));
          if (reading !== null) best[end] = [...before, reading];
        }
      }
      const found = best[text.length];
      return found && found.length > 1 ? found.join(" ") : null;
    }
  }
  var DIGIT_WORDS = ["kh\xF4ng", "m\u1ED9t", "hai", "ba", "b\u1ED1n", "n\u0103m", "s\xE1u", "b\u1EA3y", "t\xE1m", "ch\xEDn"];
  var SOUND_TAG = /\[[^\]\d]{1,30}\]/gu;
  var VERSION = /(?<=(?:(?<![\p{L}\p{M}\d])[A-Za-z0-9+#]*[A-Z][A-Za-z0-9+#]*|phiên bản|version|bản|(?<![\p{L}\p{M}])v)[\s-]?)(\d+)\.(\d{1,3})(?!\d|[.,]\d)/gu;
  function loosen(text) {
    return text.replace(new RegExp("(\\p{L})\\+\\+", "gu"), "$1 plus plus").replace(new RegExp("(\\p{L})#", "gu"), "$1 sharp").replace(/\d+(?:\.\d+){2,}/gu, (version) => version.split(".").join(" ch\u1EA5m ")).replace(/(\d),(?=\d{3}(?!\d))/gu, "$1").replace(/(\d)\s*\/\s*(?=\d)/gu, "$1 tr\xEAn ").replace(/(\d)\s*[-–]\s*(?=\d)/gu, "$1 \u0111\u1EBFn ").replace(new RegExp("(\\p{L})(?=\\d)|(\\d)(?=\\p{L})", "gu"), "$1$2 ").replace(/(?<!\d):|:(?!\d)/gu, " ").replace(/[-_/\\@#~`*<>[\]{}|^$=+]/gu, " ");
  }
  function protectedReading(text) {
    const protectedWords = [];
    const protectedText = text.replace(/\b[a-z]*[fjwz][a-z]*\b/giu, (word) => {
      protectedWords.push(word);
      return String.fromCharCode(57344 + protectedWords.length - 1);
    });
    const normalized = normalizeVietnameseSpeech(protectedText);
    return normalized.replace(
      /[\ue000-\uefff]/gu,
      (marker) => protectedWords[marker.charCodeAt(0) - 57344] ?? marker
    );
  }
  function normalizeKokoroText(text) {
    if (!text.trim() || text.length > 2e3)
      throw new Error("Use 1\u20132000 characters for Kokoro speech.");
    text = text.replace(SOUND_TAG, " ").trim() || ".";
    text = text.replace(VERSION, "$1 ch\u1EA5m $2");
    try {
      return protectedReading(text);
    } catch {
    }
    const loose = loosen(text);
    try {
      return protectedReading(loose);
    } catch {
      return loose.replace(/\d/gu, (digit) => ` ${DIGIT_WORDS[Number(digit)]} `).replace(/[^\p{L}\p{M}\s.,!?;]/gu, " ").replace(/\s+/gu, " ").trim();
    }
  }
  function adapt(raw, source) {
    const english = raw.startsWith("<en>");
    let phones = raw.replace(/<\/?en>/gu, "").replace(/tʃ/gu, "\u02A7").replace(/dʒ/gu, "\u02A4").replace(/t̪/gu, "t").replace(/ɗ/gu, "d").replace(/ʐ/gu, "\u0292").replace(/e-/gu, "\xE6").replace(/[\u032a\u0329]/gu, "");
    if (!english) {
      phones = phones.replace(/[1-7ɜ]/gu, (tone) => TONES[tone] ?? tone);
      const word = source.toLowerCase();
      if (word.startsWith("th")) phones = phones.replace("t", "\u03B8");
      else if (word.startsWith("tr")) phones = phones.replace("\u02A7", "\u0288\u0282");
      else if (word.startsWith("gi")) phones = phones.replace("z", "\u029D");
      else if (/^s(?![chklmnptw])/u.test(word)) phones = phones.replace("s", "\u0282");
    }
    return phones;
  }
  function phonemizeChunks(text, dictionary, vocab) {
    const normalized = normalizeKokoroText(text), warnings = [], chunks = [];
    let words = [], raws = [];
    const length = (items) => Array.from(items.join(" ")).length;
    const flush = (count = words.length) => {
      const phonemes = raws.slice(0, count).join(" ").trim();
      const text2 = words.slice(0, count).join(" ");
      words = words.slice(count);
      raws = raws.slice(count);
      if (!phonemes) return;
      chunks.push({
        text: text2,
        phonemes,
        tokens: [
          0,
          ...Array.from(phonemes, (char) => {
            const id = vocab[char];
            if (id === void 0)
              throw new Error(`Unsupported phoneme ${JSON.stringify(char)}. No text was discarded.`);
            return id;
          }),
          0
        ]
      });
    };
    const split = () => {
      for (const boundary of [/[.!?]$/u, /[,;:]$/u])
        for (let index = words.length - 1; index > 0; index--)
          if (boundary.test(words[index - 1] ?? "")) return index;
      return words.length;
    };
    for (const token of normalized.match(/[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*|[^\s\p{L}\p{M}]/gu) ?? []) {
      let raw;
      if (new RegExp("^\\p{L}", "u").test(token)) {
        const acronym = ACRONYM.test(token) && token.length <= 5;
        const known = PRONUNCIATIONS[token.toLowerCase()] ?? dictionary.lookup(token, acronym);
        const compound = known || acronym ? null : compoundReading(token, dictionary);
        if (acronym && !known?.startsWith("<en>") || SPELLED.has(token.toLowerCase()))
          raw = Array.from(token.toLowerCase(), (char) => LETTERS[char] ?? "").join(" ");
        else if (known) raw = adapt(known, token);
        else if (compound !== null) raw = compound;
        else {
          warnings.push(`Spelled out-of-dictionary token: ${token}`);
          raw = Array.from(token.toLowerCase(), (char) => LETTERS[char] ?? "").filter(Boolean).join(" ");
          if (!raw) {
            warnings.push(`Unpronounceable token left out: ${token}`);
            continue;
          }
        }
      } else if (/^[.,!?;:—…"()“”]$/u.test(token)) raw = token;
      else {
        warnings.push(`Symbol left out: ${token}`);
        continue;
      }
      if (Array.from(raw).length > 480) throw new Error("One token exceeds the model context.");
      while (words.length > 0 && length([...raws, raw]) > 480) flush(split());
      words.push(token);
      raws.push(raw);
    }
    flush();
    if (!chunks.length) {
      words.push(".");
      raws.push(".");
      flush();
    }
    return { normalized, chunks, warnings };
  }
  return __toCommonJS(entry_exports);
})();
