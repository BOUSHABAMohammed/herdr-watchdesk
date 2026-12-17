import { exec, window } from 'herdr'

// Retry only a missing executable. Never replay a request after a script starts.
export async function python(args, timeout) {
  const programs = window()?.platform === 'windows' ? ['python3', 'python', 'py'] : ['/usr/bin/python3', 'python3']
  for (const program of programs) {
    try {
      return await exec(program, program === 'py' ? ['-3', ...args] : args, { timeout })
    } catch (error) {
      if (!/not found|no such file|os error 2|ENOENT|cannot find/i.test(String(error))) throw error
    }
  }
  throw Error('Python 3 unavailable')
}
