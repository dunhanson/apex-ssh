import { defineConfig, externalizeDepsPlugin, loadEnv } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'

const config = {
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    }
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    }
  }
}

export default defineConfig(({ command, mode }) => {
  if (command === 'serve' && process.platform === 'win32' && !process.env.ELECTRON_EXEC_PATH) {
    const { ELECTRON_EXEC_PATH: localElectron } = loadEnv(mode, process.cwd(), 'ELECTRON_EXEC_PATH')
    if (localElectron) {
      if (!existsSync(localElectron)) {
        throw new Error(`找不到本地配置的 Electron：${localElectron}。请检查 .env.development.local。`)
      }
      process.env.ELECTRON_EXEC_PATH = localElectron
    }
  }
  return config
})
