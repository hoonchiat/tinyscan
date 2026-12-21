/* QEMU stm32vldiscovery (STM32F100RB): 128 KB flash, 8 KB RAM */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 128K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 8K
}
INCLUDE sections.ld
