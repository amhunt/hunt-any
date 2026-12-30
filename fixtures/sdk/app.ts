import type { Customer } from 'some-sdk'

export function diff(current: Customer, previous: Customer) {
  return current.name === previous.name ? null : current.name
}
