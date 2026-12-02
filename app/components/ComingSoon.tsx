import Link from 'next/link'

/**
 * Placeholder for sections that exist in the code but aren't open to students
 * yet (Portfolio, Alumni Corner, CAS). Each section's layout.tsx renders this
 * instead of its page, so the page never runs and its data is never loaded.
 * To open a section again, delete its layout.tsx.
 */
export default function ComingSoon({ title, icon, text }: { title: string; icon: string; text: string }) {
  return (
    <main className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
      <div className="bg-white rounded-2xl border border-gray-100 p-8 w-full max-w-md text-center shadow-sm">
        <div className="text-4xl mb-4">{icon}</div>
        <span className="inline-block text-xs font-semibold text-indigo-700 bg-indigo-50 px-3 py-1 rounded-full mb-3">Coming soon</span>
        <h1 className="text-2xl font-bold text-gray-900 mb-2">{title}</h1>
        <p className="text-sm text-gray-500 mb-6 leading-relaxed">{text}</p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link href="/match" className="bg-indigo-900 text-white px-5 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-800">University Match →</Link>
          <Link href="/coach" className="border border-indigo-200 text-indigo-900 px-5 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-50">Coach Corner →</Link>
        </div>
        <Link href="/dashboard" className="block text-xs text-gray-400 hover:text-indigo-700 mt-6">← Back to dashboard</Link>
      </div>
    </main>
  )
}
