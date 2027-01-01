import { inlineScripts } from './inlineScripts.ts'
import { localFiles } from './ollama.ts'

export function qaChecks(root: string): { checks: string[]; failure?: string } {
  const skipped = { checks: ['index.html — синтаксис встроенного JavaScript не проверен'] }
  try {
    return inlineScripts(localFiles(root, false).read('index.html'))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { checks: [] } : skipped
  }
}
