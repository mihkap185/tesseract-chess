// Basic safety for typed chat: short, no links, bad words starred out. Nothing is stored.
import { RegExpMatcher, TextCensor, asteriskCensorStrategy, englishDataset, englishRecommendedTransformers } from 'obscenity';

const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const censor = new TextCensor().setStrategy(asteriskCensorStrategy());
export const MAX_CHAT = 200;
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|gg|co|me|dev|app|xyz|info|tv|ly|link|site|online|shop|ru|cn|uk|us)\b(?:\/\S*)?/gi;

export function cleanChat(raw) {
  if (typeof raw !== 'string') return '';
  // control and text-direction characters can hide or scramble what is shown
  const text = [...raw.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, MAX_CHAT).join('').replace(LINK, '[link removed]');
  return censor.applyTo(text, matcher.getAllMatches(text, true));
}
