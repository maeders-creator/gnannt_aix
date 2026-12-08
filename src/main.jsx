import CalculatorWindow from './CalculatorWindow.jsx'
import React, { useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import MonteurApp from './MonteurApp.jsx'
import ProductionRoute from './ProductionRoute.jsx'
import { MONTEUR_SESSION } from './monteurApi'
import './styles.css'

function Root() {
  const [hash, setHash] = useState(window.location.hash)
  let rememberedMonteur = false
  try { rememberedMonteur = Boolean(localStorage.getItem(MONTEUR_SESSION)) } catch {}
  const isMonteur = hash.startsWith('#monteur') || ((!hash || hash === '#') && rememberedMonteur)
  useEffect(() => {
    const route = () => setHash(window.location.hash)
    window.addEventListener('hashchange', route)
    return () => window.removeEventListener('hashchange', route)
  }, [])
  useEffect(() => {
    document.title = new URLSearchParams(window.location.search).has('aufmass') ? 'Gnannt · Aufmaß' : new URLSearchParams(window.location.search).has('calculator') ? 'Gnannt · Fensterkalkulator' : hash.startsWith('#screen') ? 'Gnannt · Produktionsbildschirm' : hash === '#produktion' ? 'Gnannt · Produktionscockpit' : isMonteur ? 'Gnannt Monteure' : 'Gnannt Produktionsplanung'
    document.querySelector('link[rel=manifest]').href = isMonteur ? '/monteur.webmanifest' : '/manifest.webmanifest'
  }, [isMonteur, hash])
  const aufmassMode = new URLSearchParams(window.location.search).get('aufmass')
  if (aufmassMode === 'monteur') return <MonteurApp aufmassWindow/>
  if (aufmassMode === 'planer') return <App aufmassWindow/>
  if(new URLSearchParams(window.location.search).has('calculator'))return <CalculatorWindow/>
  if(hash === '#screen' || hash.startsWith('#screen?'))return <ProductionRoute key="production-screen" mode="screen"/>
  if(hash === '#produktion')return <ProductionRoute key="production-workspace"/>
  return isMonteur ? <MonteurApp key={hash}/> : <App />
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
