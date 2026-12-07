import { createLazySurface } from '@/components/lazy-surface'

const systemsWorkspaceLoader = () => import('@/components/workbook/systems-workspace').then((module) => ({
  default: module.SystemsWorkspace,
}))

export const SystemsWorkspace = createLazySurface(systemsWorkspaceLoader, {
  displayName: 'Systems',
  loadingLabel: 'Loading systems',
  loadingClassName: 'min-h-0 min-w-0 flex-1 rounded-none border-0 bg-[#fbf8f1]',
})
