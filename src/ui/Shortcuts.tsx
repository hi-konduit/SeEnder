import { isMac } from '../timeline/shortcuts'
import { Modal } from './Modal'
import { caps, SHORTCUTS } from './shortcutList'
import { useUi } from './uiState'
import './Shortcuts.css'

const close = () => useUi.setState({ dialog: null })

/** All keys on one page. Opened with ? or the keyboard button; ?, Escape or a click outside closes it. */
export function ShortcutsDialog() {
  return (
    <Modal title="Keyboard shortcuts" onClose={close} width={1080}>
      <div className="shortcuts">
        {SHORTCUTS.map(group => (
          <section key={group.title} aria-label={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.items.map(item => (
                <div key={item.does}>
                  <dt>{item.does}</dt>
                  <dd>{item.keys.map(combo => <span key={combo}>{caps(combo, isMac).map((cap, i) => <kbd key={i}>{cap}</kbd>)}</span>)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  )
}
