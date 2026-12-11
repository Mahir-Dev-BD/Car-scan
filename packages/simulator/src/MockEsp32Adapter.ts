import { TransportBackedAdapter } from '@kurumadiag/adapter-interface';
import type { VehicleProfile } from '@kurumadiag/vehicle-data';
import {
  MockEsp32Transport,
  type MockEsp32ConnectionStage,
  type MockEsp32FailureScenario,
  type MockEsp32TransportOptions,
} from './MockEsp32Transport';
import type {
  FaultInjectionConfig,
  SimulatedDtcSeed,
  SimulationScenarioId,
} from './types';

/**
 * Transport-backed adapter wrapping `MockEsp32Transport` (software-only ESP32 bridge
 * simulation over the versioned ESP32 JSON protocol).
 */
export class MockEsp32Adapter extends TransportBackedAdapter {
  private readonly mockEsp32Transport: MockEsp32Transport;

  constructor(options: MockEsp32TransportOptions) {
    const transport = new MockEsp32Transport(options);
    super({ transport });
    this.mockEsp32Transport = transport;
  }

  public getMockEsp32Transport(): MockEsp32Transport {
    return this.mockEsp32Transport;
  }

  public getDetailedStage(): MockEsp32ConnectionStage {
    return this.mockEsp32Transport.getDetailedStage();
  }

  public onDetailedStageChange(
    listener: (stage: MockEsp32ConnectionStage) => void
  ): () => void {
    return this.mockEsp32Transport.onDetailedStageChange(listener);
  }

  public setFailureScenario(scenario: MockEsp32FailureScenario): void {
    this.mockEsp32Transport.setFailureScenario(scenario);
  }

  public getFailureScenario(): MockEsp32FailureScenario {
    return this.mockEsp32Transport.getFailureScenario();
  }

  public setVehicleProfile(profile: VehicleProfile): void {
    this.mockEsp32Transport.setVehicleProfile(profile);
  }

  public getVehicleProfile(): VehicleProfile {
    return this.mockEsp32Transport.getVehicleProfile();
  }

  public setSimulatedProtocol(protocol?: string): void {
    this.mockEsp32Transport.setSimulatedProtocol(protocol);
  }

  public setScenario(scenario: SimulationScenarioId): void {
    this.mockEsp32Transport.setScenario(scenario);
  }

  public getScenario(): SimulationScenarioId {
    return this.mockEsp32Transport.getScenario();
  }

  public getActiveDtcs(): SimulatedDtcSeed[] {
    return this.mockEsp32Transport.getActiveDtcs();
  }

  public setSimulatedDtcs(
    dtcs: SimulatedDtcSeed[],
    freezeFrameTriggerDtc?: string | null
  ): void {
    this.mockEsp32Transport.setSimulatedDtcs(dtcs, freezeFrameTriggerDtc);
  }

  public setFreezeFrameTriggerDtc(triggerDtc: string | null | undefined): void {
    this.mockEsp32Transport.setFreezeFrameTriggerDtc(triggerDtc);
  }

  public setFaultInjection(partial: Partial<FaultInjectionConfig>): void {
    this.mockEsp32Transport.setFaultInjection(partial);
  }

  public getFaultInjection(): FaultInjectionConfig {
    return this.mockEsp32Transport.getFaultInjection();
  }

  public resetScenarioDtcs(): void {
    this.mockEsp32Transport.resetScenarioDtcs();
  }

  public simulateUnexpectedDisconnect(reason?: string): void {
    this.mockEsp32Transport.simulateUnexpectedDisconnect(reason);
  }

  public dispose(): void {
    this.mockEsp32Transport.dispose();
  }
}
