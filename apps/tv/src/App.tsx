import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import SplashScreen from './components/SplashScreen';
import TVNavbar from './components/TVNavbar';
import DebugOverlay from './components/DebugOverlay';
import LoginPage from './pages/LoginPage';
import CineClubPage from './pages/CineClubPage';
import HomePage from './pages/HomePage';
import DetailPage from './pages/DetailPage';
import PlayerPage from './pages/PlayerPage';
import SearchPage from './pages/SearchPage';
import ListPage from './pages/ListPage';
import CollectionsPage from './pages/CollectionsPage';
import SettingsPage from './pages/SettingsPage';
import { tokens } from './lib/tokens';
import { getMe, getMyCineClubs } from './lib/api';

const DEBUG = import.meta.env.VITE_DEBUG === 'true' || window.location.search.includes('debug');

export type Screen =
  | { name: 'splash' }
  | { name: 'login' }
  | { name: 'cineclub' }
  | { name: 'home' }
  | { name: 'films' }
  | { name: 'series' }
  | { name: 'collections' }
  | { name: 'collection'; collectionId: number }
  | { name: 'search' }
  | { name: 'detail'; mediaId: number; mediaType: 'movie' | 'series' }
  | { name: 'player'; mediaId: number; episodeId?: number; title?: string; seriesTitle?: string; videoQuality?: string; hdr?: boolean }
  | { name: 'settings' };

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'splash' });
  const [prevScreen, setPrevScreen] = useState<Screen>({ name: 'home' });
  const [splashDone, setSplashDone] = useState(false);
  const [navFocused, setNavFocused] = useState(false);

  const handleSplashDone = useCallback(() => setSplashDone(true), []);

  const { data: me, isError: meError } = useQuery({
    queryKey: ['me'],
    queryFn: getMe,
    enabled: splashDone && !!tokens.getAccess(),
    retry: false,
  });

  useQuery({
    queryKey: ['cineClubs'],
    queryFn: getMyCineClubs,
    enabled: !!me,
  });

  useEffect(() => {
    if (!splashDone) return;
    if (!tokens.getAccess()) {
      setScreen({ name: 'login' });
      return;
    }
    if (meError) {
      tokens.clear();
      setScreen({ name: 'login' });
      return;
    }
    if (me) {
      const club = tokens.getCineClub();
      if (!club) setScreen({ name: 'cineclub' });
      else setScreen({ name: 'home' });
    }
  }, [splashDone, me, meError]);

  const navigate = (s: Screen) => {
    setNavFocused(false);
    setPrevScreen(screen);
    setScreen(s);
  };

  const handleLogout = () => {
    tokens.clear();
    setNavFocused(false);
    setScreen({ name: 'login' });
  };

  const handleChangeCineClub = () => {
    setNavFocused(false);
    setScreen({ name: 'cineclub' });
  };

  if (screen.name === 'splash') {
    // Le splash s'efface au bout de 3 s : s'il reste affiché après ça (session
    // en cours de vérification, ou requête qui n'aboutit pas), on montrerait un
    // écran noir. On bascule sur un état de chargement explicite.
    if (splashDone) {
      return (
        <div style={{
          position: 'fixed', top: 0, right: 0, bottom: 0, left: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: '#07070a', color: 'var(--text-muted)', fontSize: '0.55rem',
        }}>
          Vérification de la session…
        </div>
      );
    }
    return <SplashScreen onDone={handleSplashDone} />;
  }

  if (screen.name === 'login') {
    return <LoginPage onLogin={() => setScreen({ name: 'cineclub' })} />;
  }

  if (screen.name === 'cineclub') {
    return <CineClubPage onSelect={() => setScreen({ name: 'home' })} />;
  }

  if (screen.name === 'player') {
    const backTarget = prevScreen.name === 'detail' ? prevScreen : { name: 'home' as const };
    return (
      <PlayerPage
        key={`${screen.mediaId}-${screen.episodeId}`}
        mediaId={screen.mediaId}
        episodeId={screen.episodeId}
        title={screen.title}
        seriesTitle={screen.seriesTitle}
        videoQuality={screen.videoQuality}
        hdr={screen.hdr}
        onBack={() => { setPrevScreen({ name: 'home' }); setScreen(backTarget); }}
        navigate={navigate}
      />
    );
  }

  // Screens with navbar
  const cineClub = tokens.getCineClub() as { name?: string } | null;
  const isAdmin = me?.isSuperAdmin === true;
  const isNavScreen =
    screen.name === 'home' ||
    screen.name === 'films' ||
    screen.name === 'series' ||
    screen.name === 'collections' ||
    screen.name === 'collection' ||
    screen.name === 'search' ||
    screen.name === 'detail';

  if (screen.name === 'settings') {
    return <SettingsPage onBack={() => setScreen(prevScreen.name === 'home' || prevScreen.name === 'films' || prevScreen.name === 'series' || prevScreen.name === 'collections' || prevScreen.name === 'collection' || prevScreen.name === 'search' ? prevScreen : { name: 'home' })} />;
  }

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {DEBUG && <DebugOverlay />}
      {isNavScreen && (
        <TVNavbar
          focused={navFocused}
          currentScreen={screen.name === 'collection' ? 'collections' : screen.name}
          cineClubName={cineClub?.name}
          isAdmin={isAdmin}
          onFocusDown={() => setNavFocused(false)}
          onNavigateHome={() => { setNavFocused(false); setScreen({ name: 'home' }); }}
          onNavigateFilms={() => { setNavFocused(false); setScreen({ name: 'films' }); }}
          onNavigateSeries={() => { setNavFocused(false); setScreen({ name: 'series' }); }}
          onNavigateCollections={() => { setNavFocused(false); setScreen({ name: 'collections' }); }}
          onNavigateSearch={() => { setNavFocused(false); setScreen({ name: 'search' }); }}
          onNavigateSettings={() => { navigate({ name: 'settings' }); }}
          onChangeCineClub={handleChangeCineClub}
          onLogout={handleLogout}
        />
      )}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        {/* HomePage stays mounted to preserve focus/scroll */}
        <div style={{ display: screen.name === 'home' ? 'block' : 'none', height: '100%' }}>
          <HomePage
            navigate={navigate}
            me={me}
            active={screen.name === 'home'}
            navFocused={navFocused && screen.name === 'home'}
            onFocusNav={() => setNavFocused(true)}
          />
        </div>

        {screen.name === 'films' && (
          <ListPage
            source={{ kind: 'movies' }}
            navigate={navigate}
            navFocused={navFocused}
            onFocusNav={() => setNavFocused(true)}
          />
        )}

        {screen.name === 'series' && (
          <ListPage
            source={{ kind: 'series' }}
            navigate={navigate}
            navFocused={navFocused}
            onFocusNav={() => setNavFocused(true)}
          />
        )}

        {screen.name === 'collections' && (
          <CollectionsPage
            navigate={navigate}
            navFocused={navFocused}
            onFocusNav={() => setNavFocused(true)}
          />
        )}

        {screen.name === 'collection' && (
          <ListPage
            key={screen.collectionId}
            source={{ kind: 'collection', id: screen.collectionId }}
            navigate={navigate}
            navFocused={navFocused}
            onFocusNav={() => setNavFocused(true)}
          />
        )}

        {screen.name === 'search' && (
          <SearchPage
            navigate={navigate}
            navFocused={navFocused}
            onFocusNav={() => setNavFocused(true)}
          />
        )}

        {screen.name === 'detail' && (
          <DetailPage
            key={screen.mediaId}
            mediaId={screen.mediaId}
            mediaType={screen.mediaType}
            navigate={navigate}
            navFocused={navFocused}
            onFocusNav={() => setNavFocused(true)}
          />
        )}
      </div>
    </div>
  );
}
