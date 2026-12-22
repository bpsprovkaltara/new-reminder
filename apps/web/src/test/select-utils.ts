import { fireEvent, screen } from '@testing-library/react'

// Open a real Radix Select in jsdom and pick an option by its visible label.
export async function chooseOption(combobox: HTMLElement, name: string | RegExp) {
  fireEvent.pointerDown(combobox, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerUp(option, { pointerType: 'mouse' })
  fireEvent.click(option)
}
