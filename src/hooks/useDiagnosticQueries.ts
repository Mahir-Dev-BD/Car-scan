import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DiagnosticSession } from '@kurumadiag/diagnostic-core';
import type { VehicleProfile } from '@kurumadiag/vehicle-data';
import {
  db,
  deleteDiagnosticSession,
  deleteVehicleProfile,
  ensureDatabaseSeeded,
  getAllSessions,
  getSessionById,
  getVehicleById,
  resetSeededDatabase,
  saveDiagnosticSession,
  saveVehicleProfile,
  updateSessionNotes,
} from '../db/database';

export function useGarageVehicles() {
  return useQuery<VehicleProfile[]>({
    queryKey: ['vehicles'],
    queryFn: async () => {
      await ensureDatabaseSeeded();
      return db.vehicles.toArray();
    },
    networkMode: 'always',
  });
}

export function useGarageVehicle(vehicleId: string | undefined) {
  return useQuery<VehicleProfile | undefined>({
    queryKey: ['vehicle', vehicleId],
    queryFn: () => (vehicleId ? getVehicleById(vehicleId) : Promise.resolve(undefined)),
    enabled: Boolean(vehicleId),
    networkMode: 'always',
  });
}

export function useSaveVehicleMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (profile: VehicleProfile) => saveVehicleProfile(profile),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      queryClient.setQueryData(['vehicle', saved.identity.id], saved);
    },
  });
}

export function useDeleteVehicleMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteVehicleProfile(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
    },
  });
}

export function useDiagnosticSessions() {
  return useQuery<DiagnosticSession[]>({
    queryKey: ['sessions'],
    queryFn: () => getAllSessions(),
    networkMode: 'always',
  });
}

export function useDiagnosticSession(sessionId: string | undefined) {
  return useQuery<DiagnosticSession | undefined>({
    queryKey: ['session', sessionId],
    queryFn: () => (sessionId ? getSessionById(sessionId) : Promise.resolve(undefined)),
    enabled: Boolean(sessionId),
    networkMode: 'always',
  });
}

export function useSaveSessionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (session: DiagnosticSession) => saveDiagnosticSession(session),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.setQueryData(['session', saved.id], saved);
    },
  });
}

export function useUpdateSessionNotesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, notes }: { id: string; notes: string }) =>
      updateSessionNotes(id, notes),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.invalidateQueries({ queryKey: ['session', vars.id] });
    },
  });
}

export function useDeleteSessionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteDiagnosticSession(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}

export function useResetDatabaseMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => resetSeededDatabase(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}
