import { prerenderPage } from '../entry-render'
import Install from '../pages/Install'

export function prerender() {
  return prerenderPage(Install)
}

if (typeof document !== 'undefined') {
  void import('../entry-client').then(({ mountPage }) => {
    mountPage(Install)
  })
}
