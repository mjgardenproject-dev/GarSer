import React from 'react';
import { Navigate } from 'react-router-dom';
import { useCompanyOnboarding } from '../../hooks/useCompanyOnboarding';
import { PageSpinner } from '../profesional/PageStates';
import TodayPage from '../profesional/TodayPage';

// /empresa: el «Hoy» de quien lleva equipo. Decide a dónde va cada cuenta según su modo (D31); lo demás que
// había aquí (equipo, marketing, datos y ajustes) está en «Mi negocio» y el calendario en «Agenda» (2026-12-27).

const CompanyHomePage: React.FC = () => {
  const { loading, stage } = useCompanyOnboarding();

  if (loading) return <PageSpinner />;
  if (stage === 'not_company') return <Navigate to="/dashboard" replace />;
  if (stage === 'none' || stage === 'draft') return <Navigate to="/empresa/solicitud" replace />;
  if (stage === 'submitted' || stage === 'rejected') return <Navigate to="/empresa/estado" replace />;

  return <TodayPage />;
};

export default CompanyHomePage;
