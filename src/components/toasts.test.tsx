import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact'
import { showToast, ToastHost } from './toasts'

// No Vitest globals (ADR-011), so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup()
})

/** A screen with one control, and the app's one toast host after it, as src/app.tsx renders them. */
function App({ control }: { control: boolean }) {
  return (
    <>
      <main>
        <h1>Shelf</h1>
        {control && <button type="button">Remove Gin</button>}
      </main>
      <ToastHost />
    </>
  )
}

function raise(onAction: () => void) {
  act(() => showToast({ message: 'Bottle removed from the shelf.', actionLabel: 'Undo', onAction }))
}

// Pressing a toast's action closes the toast, and the focused button with it:
// the focus goes back to where it came from, or to the screen's heading, never
// to <body> (ADR-003 Consequences; chrispezza/barback#175).
describe('ToastHost, when its action is pressed from the keyboard', () => {
  it('runs the action and hands the focus back to where it came from', () => {
    const onAction = vi.fn()
    render(<App control />)
    raise(onAction)
    const control = screen.getByRole('button', { name: 'Remove Gin' })
    control.focus()
    const undo = screen.getByRole('button', { name: 'Undo' })
    act(() => undo.focus())
    act(() => {
      fireEvent.click(undo)
    })
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(document.activeElement).toBe(control)
    // A control keeps its own place in the tab order.
    expect(control.hasAttribute('tabindex')).toBe(false)
  })

  it('hands the focus to the screen’s heading when where it came from has gone', () => {
    const { rerender } = render(<App control />)
    raise(() => {})
    screen.getByRole('button', { name: 'Remove Gin' }).focus()
    const undo = screen.getByRole('button', { name: 'Undo' })
    act(() => undo.focus())
    rerender(<App control={false} />)
    act(() => {
      fireEvent.click(undo)
    })
    const heading = screen.getByRole('heading', { level: 1 })
    expect(document.activeElement).toBe(heading)
    expect(heading.getAttribute('tabindex')).toBe('-1')
  })

  it('leaves the focus alone when the action is pressed by a pointer from elsewhere', () => {
    render(<App control />)
    raise(() => {})
    const control = screen.getByRole('button', { name: 'Remove Gin' })
    control.focus()
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    })
    expect(document.activeElement).toBe(control)
  })
})
