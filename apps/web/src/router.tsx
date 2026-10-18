import { createBrowserRouter, Navigate } from 'react-router';
import App from './App';
import HomePage from './pages/HomePage';
import FilmsPage from './pages/FilmsPage';
import SeriesPage from './pages/SeriesPage';
import MediaDetailPage from './pages/MediaDetailPage';
import RecommendationDetailPage from './pages/RecommendationDetailPage';
import RecommendationsPage from './pages/RecommendationsPage';
import SearchPage from './pages/SearchPage';
import CollectionsPage from './pages/CollectionsPage';
import CollectionDetailPage from './pages/CollectionDetailPage';
import LoginPage from './pages/LoginPage';
import CineClubSelectorPage from './pages/CineClubSelectorPage';
import DashboardPage from './pages/backoffice/DashboardPage';
import MediaListPage from './pages/backoffice/MediaListPage';
import MediaEditPage from './pages/backoffice/MediaEditPage';
import SyncPage from './pages/backoffice/SyncPage';
import SettingsPage from './pages/backoffice/SettingsPage';
import UsersPage from './pages/backoffice/UsersPage';
import MyProfilePage from './pages/backoffice/MyProfilePage';
import JobsPage from './pages/backoffice/JobsPage';
import LibraryPage from './pages/backoffice/LibraryPage';
import { WebappLayout } from './components/layout/WebappLayout';
import { BackofficeLayout } from './components/layout/BackofficeLayout';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <App />,
    children: [
      { path: 'login', element: <LoginPage /> },
      { path: 'cineclubs', element: <CineClubSelectorPage /> },
      {
        element: <WebappLayout />,
        children: [
          { index: true, element: <HomePage /> },
          { path: 'films', element: <FilmsPage /> },
          { path: 'series', element: <SeriesPage /> },
          { path: 'listes', element: <CollectionsPage /> },
          { path: 'listes/:id', element: <CollectionDetailPage /> },
          { path: 'recos', element: <RecommendationsPage /> },
          { path: 'media/:id', element: <MediaDetailPage /> },
          { path: 'recommendation/:id', element: <RecommendationDetailPage /> },
          { path: 'search', element: <SearchPage /> },
        ],
      },
      {
        path: 'admin',
        children: [
          {
            element: <BackofficeLayout />,
            children: [
              { path: 'dashboard', element: <DashboardPage /> },
              { path: 'media', element: <MediaListPage /> },
              { path: 'media/:id', element: <MediaEditPage /> },
              { path: 'sync', element: <SyncPage /> },
              { path: 'jobs', element: <JobsPage /> },
              { path: 'library', element: <LibraryPage /> },
              { path: 'settings', element: <SettingsPage /> },
              { path: 'users', element: <UsersPage /> },
              { path: 'profile', element: <MyProfilePage /> },
            ],
          },
          { index: true, element: <Navigate to="/admin/dashboard" replace /> },
          { path: '*', element: <Navigate to="/admin/dashboard" replace /> },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
