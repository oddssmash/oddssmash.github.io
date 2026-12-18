// Hero skill kit from a Liquipedia hero page: one entry per skill slot with its tags, cooldown (first and last level, no
// items) and the crowd control its text describes. Sentences about immunity, cleansing or interruption are left out, so
// "can only be interrupted by Suppression" does not count as a suppress. Slow is kept apart: it is not hard control.
const HARD = { stun: /\bstun/i, airborne: /airborne|knock\w* (?:[\w']+ ){0,3}up\b/i, knockback: /knock\w* (?:[\w']+ ){0,3}back|push(?:es|ing) (?:[\w']+ ){0,4}(?:enem\w*|them|back|targets?)/i, suppress: /suppress/i, immobilize: /immobiliz|\broot(?:s|ed|ing)?\b/i, taunt: /taunt/i, freeze: /freez|frozen/i, petrify: /petrif/i, silence: /silenc/i, pull: /\bpull(?:s|ed|ing)?\b|\bdrag(?:s|ged|ging)?\b/i, charm: /\bcharm/i, terrify: /terrif/i, transform: /transform\w* (?:[\w']+ ){0,4}(?:enem\w*|targets?)|polymorph/i };
// sentences that describe the hero itself, a condition or a name, not control put on an enemy
const SELF = /pulls (?:her|him|himself|herself|the bandage)\b|she becomes|he becomes|freez\w+ herself|controlled by|not considered a control|mecha suppression|damage to airborne|when hit by her|drag one skill|drag the joystick|effects can also affect/i;
const SLOT = (s) => (/^ult/i.test(s) ? "U" : /^passive/i.test(s) ? "P" : /^special/i.test(s) ? "X" : (s.match(/^skill (\d)/i) || [])[1] || null);
export function heroKit(text) {
  const parts = String(text || "").split(/^={2,4}[ \t]*([^=\n]+?)[ \t]*={2,4}[ \t]*$/m), out = new Map();
  for (let i = 1; i < parts.length; i += 2) {
    const slot = SLOT(parts[i].trim()); if (!slot) continue;
    for (const c of parts[i + 1].split("{{AbilityCard").slice(1)) {
      const g = (k) => (c.match(new RegExp(`\\|[ \\t]*${k}[ \\t]*=([^\\n|]*)`)) || [])[1]?.trim() || "";
      let d = (c.match(/\|[ \t]*desc[ \t]*=([\s\S]*?)(?=\n[ \t]*\||\n\}\})/) || [])[1] || "";
      d = d.replace(/\{\{[^{}]*\|([^{}|]*)\}\}/g, "$1").replace(/'''?/g, "").replace(/<br\s*\/?>/gi, ". ");
      const says = d.split(/(?<=[.;!])\s+/).filter((x) => !/immun|interrupt|cannot be|can't be|remov\w* (?:[\w']+ ){0,3}(?:control|debuff|effect)|cleans|resist/i.test(x) && !SELF.test(x)).join(" ");
      const tags = g("type").split(",").map((x) => x.trim().replace(/2$/, "")).filter(Boolean), tagged = tags.includes("CC");
      let cc = Object.entries(HARD).filter(([, re]) => re.test(says)).map(([k]) => k);
      if (tagged && !cc.length) cc = ["control"]; // tagged as control but the text uses another word
      const cd = ((c.match(/=[ \t]*Cooldown[ \t]*\n?\|[ \t]*stats\d_value[ \t]*=([^\n|]*)/i) || [])[1] || g("cd")).split("/").map(Number).filter((x) => x > 0);
      const o = out.get(slot) || { s: slot, n: g("name"), t: [], cd: null, cc: [] };
      o.t = [...new Set([...o.t, ...tags])]; o.cc = [...new Set([...o.cc, ...cc])]; if (cc.length && tags.includes("AOE")) o.area = 1; if (!o.cd && cd.length) o.cd = [cd[0], cd.at(-1)]; out.set(slot, o);
    }
  }
  return [...out.values()];
}
