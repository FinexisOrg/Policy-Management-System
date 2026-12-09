import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import type { Role } from './types'

/** The app's modules. Introducer Intelligence, Content Studio and LinkedIn Outreach were removed (Kumar, 9 Dec 2026). */
export const MODULE_KEYS = ['pi_requests', 'product_matrix', 'knowledge_hub'] as const
export type ModuleKey = typeof MODULE_KEYS[number]

/** True for a module the app still has. A database that has not run 1zg-upgrade.sql still lists the removed
 *  modules; they are dropped here so they never show anywhere. */
export const isModuleKey = (k: string): k is ModuleKey => (MODULE_KEYS as readonly string[]).includes(k)

export interface AppModule {
  key: ModuleKey
  name: string
  description: string
  live: boolean
  /** Roles the module can ever be given to. */
  roles: Role[]
  sort: number
}

/** Where each live module opens. */
export const MODULE_HOME: Partial<Record<ModuleKey, string>> = { pi_requests: '/board', product_matrix: '/matrix', knowledge_hub: '/kb' }

export async function loadModules(): Promise<AppModule[]> {
  const { data } = await supabase.from('app_modules').select('*').order('sort')
  return ((data as AppModule[]) ?? []).filter((m) => isModuleKey(m.key))
}

export function useModules() {
  const [mods, setMods] = useState<AppModule[]>([])
  useEffect(() => { loadModules().then(setMods) }, [])
  return mods
}

/** Ids of the people whose PI Requests module is on (only they can be given requests). */
export function usePiMembers() {
  const [ids, setIds] = useState<Set<string> | null>(null)
  useEffect(() => {
    supabase.rpc('module_members', { p_module: 'pi_requests' }).then(({ data, error }) =>
      setIds(error ? null : new Set(((data as string[] | null) ?? []))))
  }, [])
  return ids
}
