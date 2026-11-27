using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pdv.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class Maquininha : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "CardBrand",
                schema: "pdv",
                table: "Payments",
                type: "character varying(30)",
                maxLength: 30,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CardLastDigits",
                schema: "pdv",
                table: "Payments",
                type: "character varying(4)",
                maxLength: 4,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ExternalStatus",
                schema: "pdv",
                table: "Payments",
                type: "character varying(40)",
                maxLength: 40,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "Installments",
                schema: "pdv",
                table: "Payments",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "StatusDetail",
                schema: "pdv",
                table: "Payments",
                type: "character varying(60)",
                maxLength: 60,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "TerminalId",
                schema: "pdv",
                table: "Payments",
                type: "character varying(80)",
                maxLength: 80,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "Settings",
                schema: "pdv",
                columns: table => new
                {
                    Key = table.Column<string>(type: "character varying(60)", maxLength: 60, nullable: false),
                    Value = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Settings", x => x.Key);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "Settings",
                schema: "pdv");

            migrationBuilder.DropColumn(
                name: "CardBrand",
                schema: "pdv",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "CardLastDigits",
                schema: "pdv",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "ExternalStatus",
                schema: "pdv",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "Installments",
                schema: "pdv",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "StatusDetail",
                schema: "pdv",
                table: "Payments");

            migrationBuilder.DropColumn(
                name: "TerminalId",
                schema: "pdv",
                table: "Payments");
        }
    }
}
