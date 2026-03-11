//app/components/Chart.tsx
'use client'

import { useEffect, useRef, useMemo } from 'react'

declare global {
  interface Window {
    TradingView?: any
  }
}

export default function TVSupraChart({ height = 400 }: { height?: number }) {
  const containerId = useMemo(
    () => `tv-supra-${Math.random().toString(36).slice(2)}`,
    []
  )
  const scriptLoadedRef = useRef(false)

  useEffect(() => {
    const mount = () => {
      if (!window.TradingView) return
      new window.TradingView.widget({
        container_id: containerId,
        symbol: 'BYBIT:SUPRAUSDT',
        interval: '1',
        autosize: true,
        theme: 'dark',
        locale: 'en',
        timezone: 'Etc/UTC',
        style: '1',

        // ✅ Keep top toolbar (so the interval control stays visible)
        hide_top_toolbar: false,
        hide_side_toolbar: false,
        hide_legend: true,
        withdateranges: false,              // removes 1D / 1W / 1M band

        disabled_features: [
            'header_symbol_search',
            'symbol_search_hot_key',
            'header_compare',
            'header_indicators',
            'timeframes_toolbar',             // extra timeframe buttons row
            'context_menus',
            'control_bar',
            'create_volume_indicator_by_default',
            'volume_force_overlay',
            'header_chart_type',
        ],

        allow_symbol_change: false,
        save_image: false,
        calendar: false,
      })
    }

    // If tv.js already on the page, mount immediately
    if (window.TradingView?.widget) {
      mount()
      return
    }

    // Inject tv.js once
    if (!scriptLoadedRef.current) {
      const s = document.createElement('script')
      s.src = 'https://s3.tradingview.com/tv.js'
      s.async = true
      s.onload = () => {
        scriptLoadedRef.current = true
        mount()
      }
      document.head.appendChild(s)
    }

    // No explicit destroy API; unmounting the container is enough
  }, [containerId])

  return <div id={containerId} style={{ width: '100%', height }} />
}