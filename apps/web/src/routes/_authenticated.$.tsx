import { createFileRoute, Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'

export const Route = createFileRoute('/_authenticated/$')({
  component: NotFound,
})

function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
      <p className="font-display text-6xl font-bold text-muted-foreground">
        404
      </p>
      <h1 className="text-lg font-semibold">Halaman tidak ditemukan</h1>
      <p className="text-sm text-muted-foreground">
        Alamat yang Anda tuju tidak tersedia atau telah dipindahkan.
      </p>
      <Button asChild>
        <Link to="/dashboard">Kembali ke Ringkasan</Link>
      </Button>
    </div>
  )
}
