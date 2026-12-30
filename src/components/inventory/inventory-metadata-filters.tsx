import { lazy, Suspense } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import type { InventoryMetadataCatalog, InventoryMetadataFilter } from '@/types/inventory-metadata'

const MetadataFilterFields = lazy(() => import('./metadata-filter-fields'))

export function InventoryMetadataFilters({ catalog, filters, onChange, dark = false }: {
  catalog: InventoryMetadataCatalog
  filters: readonly InventoryMetadataFilter[]
  onChange(filters: InventoryMetadataFilter[]): void
  dark?: boolean
}) {
  const activeCount = filters.length
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={dark ? 'h-9 border-white/10 bg-[#11151b] text-[#f7f1e8] hover:bg-white/10 hover:text-white' : 'h-9 bg-white'}>
          <SlidersHorizontal className="size-3.5" /> Metadata {activeCount ? <span className="font-bold">{activeCount}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-0">
        <PopoverHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <PopoverTitle>Metadata filters</PopoverTitle>
          {activeCount ? <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}><X className="size-3.5" /> Clear</Button> : null}
        </PopoverHeader>
        <Suspense fallback={<div role="status" className="h-[min(32rem,70vh)] p-4 text-sm">Loading filters...</div>}>
          <MetadataFilterFields catalog={catalog} filters={filters} onChange={onChange} />
        </Suspense>
      </PopoverContent>
    </Popover>
  )
}
