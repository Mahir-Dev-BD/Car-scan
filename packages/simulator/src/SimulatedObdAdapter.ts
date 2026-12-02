import { TransportBackedAdapter } from '@kurumadiag/adapter-interface';
import type { VehicleProfile } from '@kurumadiag/vehicle-data';
import { SimulatedTransport, SIMULATION_SCENARIOS } from './SimulatedTransport';
import type {
  FaultInjectionConfig,
  SimulatedDtcSeed,
  SimulationScenarioId,
  SimulatorOptions,
} from './types';

export { SIMULATION_SCENARIOS };

export class SimulatedObdAdapter extends TransportBackedAdapter {
  private readonly simulatedTransport: SimulatedTransport;

  constructor(options: SimulatorOptions) {
    const transport = new SimulatedTransport(options);
    super({ transport });
    this.simulatedTransport = transport;
  }

  public getSimulatedTransport(): SimulatedTransport {
    return this.simulatedTransport;
  }

  public setVehicleProfile(profile: VehicleProfile): void {
    this.simulatedTransport.setVehicleProfile(profile);
  }

  public getVehicleProfile(): VehicleProfile {
    return this.simulatedTransport.getVehicleProfile();
  }

  public setSimulatedProtocol(protocol?: string): void {
    this.simulatedTransport.setSimulatedProtocol(protocol);
  }

  public setScenario(scenario: SimulationScenarioId): void {
    this.simulatedTransport.setScenario(scenario);
  }

  public getScenario(): SimulationScenarioId {
    return this.simulatedTransport.getScenario();
  }

  public getActiveDtcs(): SimulatedDtcSeed[] {
    return this.simulatedTransport.getActiveDtcs();
  }

  public setSimulatedDtcs(
    dtcs: SimulatedDtcSeed[],
    freezeFrameTriggerDtc?: string | null
  ): void {
    this.simulatedTransport.setSimulatedDtcs(dtcs, freezeFrameTriggerDtc);
  }

  public setFreezeFrameTriggerDtc(triggerDtc: string | null | undefined): void {
    this.simulatedTransport.setFreezeFrameTriggerDtc(triggerDtc);
  }

  public setFaultInjection(partial: Partial<FaultInjectionConfig>): void {
    this.simulatedTransport.setFaultInjection(partial);
  }

  public getFaultInjection(): FaultInjectionConfig {
    return this.simulatedTransport.getFaultInjection();
  }

  public resetScenarioDtcs(): void {
    this.simulatedTransport.resetScenarioDtcs();
  }

  public simulateUnexpectedDisconnect(reason?: string): void {
    this.simulatedTransport.simulateUnexpectedDisconnect(reason);
  }
}
