/**
 * Every key the editor answers to, as the shortcuts window lists them. timeline/shortcuts.ts and useBrowserKeys act on them:
 * a new key there belongs here and in the README too. The browser test presses each one.
 */
export interface Shortcut {
  /** Any of these does it. "Mod" is Command on a Mac and Ctrl everywhere else. */
  keys: string[]
  does: string
  /** Done with the mouse or trackpad, not by a key alone. */
  hand?: true
}

export const SHORTCUTS: { title: string; items: Shortcut[] }[] = [
  { title: 'Play and move', items: [
    { keys: ['Space'], does: 'Play or stop' },
    { keys: ['J', 'K', 'L'], does: 'Backwards, stop, forwards' },
    { keys: ['←', '→'], does: 'One frame' },
    { keys: ['Shift+←', 'Shift+→'], does: 'Ten frames' },
    { keys: ['↑', '↓'], does: 'Previous or next cut' },
    { keys: ['Home', 'End'], does: 'Start or end of the film' },
    { keys: ['Shift+F'], does: 'Save this frame as a picture' },
  ] },
  { title: 'Add media', items: [
    { keys: ['E'], does: 'Append to the end' },
    { keys: ['W'], does: 'Insert at the playhead' },
    { keys: ['Q'], does: 'Connect above the storyline' },
    { keys: ['I', 'O'], does: 'Mark start and end in the browser' },
  ] },
  { title: 'Tools', items: [
    { keys: ['A'], does: 'Select' },
    { keys: ['T'], does: 'Trim, roll and slip' },
    { keys: ['B'], does: 'Blade' },
    { keys: ['N'], does: 'Snapping on or off' },
    { keys: ['M'], does: 'Add a marker' },
  ] },
  { title: 'Edit', items: [
    { keys: ['Mod+Z'], does: 'Undo' },
    { keys: ['Mod+Shift+Z'], does: 'Redo' },
    { keys: ['Mod+B'], does: 'Cut at the playhead' },
    { keys: ['Backspace'], does: 'Delete and close the gap' },
    { keys: ['Shift+Backspace'], does: 'Delete and leave a gap' },
    { keys: [',', '.'], does: 'Nudge one frame (Shift: ten)' },
    { keys: ['Mod+C', 'Mod+X', 'Mod+V'], does: 'Copy, cut, paste' },
    { keys: ['Alt+V'], does: 'Paste as connected clips' },
    { keys: ['Mod+D'], does: 'Duplicate' },
    { keys: ['Mod+A'], does: 'Select everything' },
    { keys: ['Mod+Shift+A', 'Esc'], does: 'Select nothing' },
  ] },
  { title: 'View', items: [
    { keys: ['Mod++', 'Mod+-'], does: 'Zoom in or out' },
    { keys: ['Shift+Z'], does: 'Fit the whole film' },
    { keys: ['Mod+scroll', 'Alt+scroll'], does: 'Zoom around the playhead', hand: true },
    { keys: ['Shift+scroll'], does: 'Move up and down the tracks', hand: true },
    { keys: ['?'], does: 'Show or hide this list' },
  ] },
  { title: 'Clips', items: [
    { keys: ['V'], does: 'Turn on or off' },
    { keys: ['Alt+S'], does: 'Hear only these clips' },
    { keys: ['Mod+R'], does: 'Speed menu' },
    { keys: ['Shift+H'], does: 'Hold this frame for 2 seconds' },
    { keys: ['Alt+T'], does: 'Cross dissolve' },
    { keys: ['Alt+G'], does: 'New compound clip' },
    { keys: ['Mod+Shift+G'], does: 'Break a compound clip apart' },
    { keys: ['Alt+click'], does: 'Volume keyframe, on the volume line', hand: true },
  ] },
]

const MAC: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧', Backspace: '⌫', Esc: 'esc' }

/** The keys to press together, as they are written on this computer's keyboard. */
export function caps(combo: string, mac: boolean): string[] {
  const parts = combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo === '+' ? ['+'] : combo.split('+')
  // Apple writes Shift before Command.
  if (mac) parts.sort((a, b) => +(b === 'Shift') - +(a === 'Shift'))
  return parts.map(k => (mac ? MAC[k] : k === 'Mod' ? 'Ctrl' : undefined) ?? (k === '-' ? '−' : k))
}
