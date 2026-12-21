/* STM32F103x8: 64 KB flash (the last 5 KB keep the program), 20 KB RAM */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 59K
    STORE (r)   : ORIGIN = 0x0800EC00, LENGTH = 5K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 20K
}
__store_start = ORIGIN(STORE);
__store_end = ORIGIN(STORE) + LENGTH(STORE);
INCLUDE sections.ld
