import type { CommandCenterApi } from '../../preload'

declare global {
  interface Window {
    cc: CommandCenterApi
  }
}
