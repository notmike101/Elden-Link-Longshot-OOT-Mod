"""Compressed file hashes relative to romfs, shared by the upgrader and installer."""

MODEL = 'Model/M2611da7a_Margit.M2611da7a_Margit.bfres.zs'
PACK = 'Pack/Actor/Enemy_M2611da7a_MargitFight.pack.zs'
GRAPH = 'AS/M2611da7a_Rct.root.asb.zs'
EVENTS = 'AnimationEvent/AsNode/M2611da7a_Rct.root.baev.zs'
BANKS = tuple(f'Model/M2611da7a_{bank}.anim.bfres.zs' for bank in ('MargitFight_A0', 'Rct', 'Sctl', 'Spc'))
CHANGED = (*BANKS, PACK, MODEL)
PACK_22586AA = '67c4bdd677b4c5fd2b9a048582ec0ed040aa74f83253b47789c9121f952fdb5c'
# The upgrader's offsets apply only to these exact inputs. The graph and events stay unchanged.
ORIGINAL = {
    MODEL: '0ddb2f567787469a9505215aa7605a3da6f571569b2362dac9499e90a54bbfce',
    PACK: 'a57f4103f575c7faddb55f2a99c07d51efd7b16f20e2589e51df1ce7b637dcea',
    GRAPH: '3b006db3b264bb97c9d0d414e0882c62a5ffed5be51b60dd07abdcdfd1f5d863',
    EVENTS: 'db6f838404bb1e93b72cc4df70e529cf658fa931f27d9e3e5bd6391bc4de2d94',
    BANKS[0]: '6383df085665a63e785a2a6ac345cf75b0723521ceba45e8b5319d317791cda3',
    BANKS[1]: '70521cf81decce22b7c4dd4de68636c158c87a0180c23e0b089ebf1a4a1665ee',
    BANKS[2]: '306a5785b4f20d7937d8266852708a43ad1567eb785a5bbbf165607652b120b0',
    BANKS[3]: '5f223172b2f28087b308acdf73641b3200630f64bd461eb156e00be563f8e8c5',
}
