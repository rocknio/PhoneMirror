import { useCallback, useEffect, useRef, useState } from 'react'
import type { TransferTask } from '../../shared/types'

/**
 * Transfer toast state shared by every window that shows transfer progress: upsert by taskId, keep at most
 * four visible, and auto-dismiss finished tasks after lingerMs. The caller owns the `transfer:progress`
 * subscription because pages filter it differently (by serial, or not at all).
 */
export function useTransferTasks(lingerMs = 3500): {
  tasks: TransferTask[]
  upsertTask: (task: TransferTask) => void
  dismissTask: (taskId: string) => void
} {
  const [tasks, setTasks] = useState<TransferTask[]>([])
  const cleanupTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const upsertTask = useCallback(
    (task: TransferTask) => {
      setTasks((prev) => {
        const idx = prev.findIndex((x) => x.taskId === task.taskId)
        if (idx >= 0) {
          const copy = prev.slice()
          copy[idx] = task
          return copy
        }
        return [...prev.slice(-3), task]
      })
      if (task.state === 'completed' || task.state === 'canceled') {
        const prevTimer = cleanupTimers.current.get(task.taskId)
        if (prevTimer) clearTimeout(prevTimer)
        const timer = setTimeout(() => {
          cleanupTimers.current.delete(task.taskId)
          setTasks((curr) => curr.filter((x) => x.taskId !== task.taskId))
        }, lingerMs)
        cleanupTimers.current.set(task.taskId, timer)
      }
    },
    [lingerMs]
  )

  const dismissTask = useCallback((taskId: string) => {
    const prevTimer = cleanupTimers.current.get(taskId)
    if (prevTimer) {
      clearTimeout(prevTimer)
      cleanupTimers.current.delete(taskId)
    }
    setTasks((curr) => curr.filter((x) => x.taskId !== taskId))
  }, [])

  useEffect(() => {
    return () => {
      for (const timer of cleanupTimers.current.values()) {
        clearTimeout(timer)
      }
      cleanupTimers.current.clear()
    }
  }, [])

  return { tasks, upsertTask, dismissTask }
}
