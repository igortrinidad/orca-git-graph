// Commit text: emoji shortcodes, links, issue links, bold and code; and dates.
import { h } from './dom'

export type IssueLink = { pattern: string; url: string }

const EMOJI: Record<string, string> = {
  art: '🎨', zap: '⚡️', fire: '🔥', bug: '🐛', ambulance: '🚑️', sparkles: '✨', memo: '📝', rocket: '🚀', lipstick: '💄',
  tada: '🎉', white_check_mark: '✅', lock: '🔒️', closed_lock_with_key: '🔐', bookmark: '🔖', rotating_light: '🚨',
  construction: '🚧', green_heart: '💚', arrow_down: '⬇️', arrow_up: '⬆️', pushpin: '📌', construction_worker: '👷',
  chart_with_upwards_trend: '📈', recycle: '♻️', heavy_plus_sign: '➕', heavy_minus_sign: '➖', wrench: '🔧', hammer: '🔨',
  globe_with_meridians: '🌐', pencil2: '✏️', poop: '💩', rewind: '⏪️', twisted_rightwards_arrows: '🔀', package: '📦️',
  alien: '👽️', truck: '🚚', page_facing_up: '📄', boom: '💥', bento: '🍱', wheelchair: '♿️', bulb: '💡', beers: '🍻',
  speech_balloon: '💬', card_file_box: '🗃️', loud_sound: '🔊', mute: '🔇', busts_in_silhouette: '👥', children_crossing: '🚸',
  building_construction: '🏗️', iphone: '📱', clown_face: '🤡', egg: '🥚', see_no_evil: '🙈', camera_flash: '📸', alembic: '⚗️',
  mag: '🔍️', label: '🏷️', seedling: '🌱', triangular_flag_on_post: '🚩', goal_net: '🥅', dizzy: '💫', wastebasket: '🗑️',
  passport_control: '🛂', adhesive_bandage: '🩹', monocle_face: '🧐', coffin: '⚰️', test_tube: '🧪', necktie: '👔',
  stethoscope: '🩺', bricks: '🧱', technologist: '🧑‍💻', money_with_wings: '💸', thread: '🧵', safety_vest: '🦺'
}

export const emojify = (text: string): string => text.replace(/:([a-z0-9_]+):/g, (whole, name) => EMOJI[name] ?? whole)

export function openUrl(url: string): void {
  void orca.shell?.openExternal(url).catch(() => undefined)
}

const linkTo = (label: string, url: string): Node => h('button', { class: 'link', title: url, onclick: () => openUrl(url) }, label)

function issueLinks(text: string, issue: IssueLink | undefined): (Node | string)[] {
  if (!issue?.pattern) {
    return [text]
  }
  const parts: (Node | string)[] = []
  let last = 0
  try {
    for (const match of text.matchAll(new RegExp(issue.pattern, 'g'))) {
      const url = issue.url.replace(/\$(\d)/g, (_, group) => encodeURIComponent(match[Number(group)] ?? ''))
      if (match[0] && /^https?:\/\//.test(url)) {
        parts.push(text.slice(last, match.index), linkTo(match[0], url))
        last = match.index + match[0].length
      }
    }
  } catch {
    return [text]
  }
  return [...parts, text.slice(last)]
}

export function richText(text: string, issue?: IssueLink): (Node | string)[] {
  return emojify(text).split(/(https?:\/\/[^\s<>"')\]]+|`[^`\n]+`|\*\*[^*\n]+\*\*)/).flatMap((part): (Node | string)[] => {
    if (/^https?:\/\//.test(part)) {
      return [linkTo(part, part)]
    }
    if (/^`.+`$/.test(part)) {
      return [h('code', { class: 'mono' }, part.slice(1, -1))]
    }
    if (/^\*\*.+\*\*$/.test(part)) {
      return [h('strong', {}, part.slice(2, -2))]
    }
    return issueLinks(part, issue)
  })
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536e6], ['month', 2592e6], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]]

export function formatDate(time: number, format: string): string {
  if (format === 'relative') {
    const age = Date.now() - time
    const [unit, size] = UNITS.find(([, ms]) => age >= ms) ?? ['minute', 6e4]
    return new Intl.RelativeTimeFormat(orca.locale, { numeric: 'auto' }).format(-Math.floor(age / size), unit as Intl.RelativeTimeFormatUnit)
  }
  return new Date(time).toLocaleString(orca.locale, { dateStyle: 'medium', ...(format === 'datetime' ? { timeStyle: 'short' } : {}) })
}
